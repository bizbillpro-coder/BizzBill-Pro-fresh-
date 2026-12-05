import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildInvoiceEscPosBytes,
  buildTestReceiptEscPosBytes,
} from '../engines/escposBuilder';
import {
  getStandaloneAppUrl,
  hasAndroidNativeHardwareBridge,
  isAndroidDevice,
  isEmbeddedIframe,
  probeBrowserHardwareFeature,
  type FeatureProbeResult,
  type NativeAndroidDeviceInfo,
} from '../engines/hardwarePermissions';
import {
  thermalPrinterManager,
  type PrinterConnectionInfo,
  type ThermalPrintResult,
} from '../engines/thermalPrinterManager';
import {
  DEFAULT_THERMAL_PRINTER_CONFIG,
  type Invoice,
  type ReceiptConfig,
  type Tenant,
  type ThermalPrinterConfig,
} from '../types';

export interface PrintedInvoiceRecord {
  invoiceId: string;
  invoiceNumber: string;
  printedAt: string;
  printerName: string;
  bytesSent: number;
  printCount: number;
}

export interface HardwareCapabilitiesSnapshot {
  serial: FeatureProbeResult;
  usb: FeatureProbeResult;
  bluetooth: FeatureProbeResult;
  inEmbeddedIframe: boolean;
  isAndroid: boolean;
  hasAndroidNativeBridge: boolean;
  standaloneUrl: string;
}

interface ThermalPrinterContextValue {
  info: PrinterConnectionInfo;
  config: ThermalPrinterConfig;
  capabilities: HardwareCapabilitiesSnapshot;
  androidDevices: NativeAndroidDeviceInfo[];
  printedInvoices: Record<string, PrintedInvoiceRecord>;
  savingConfig: boolean;
  updateConfig: (patch: Partial<ThermalPrinterConfig>) => void;
  saveConfig: (configOverride?: ThermalPrinterConfig) => Promise<void>;
  refreshCapabilities: () => void;
  refreshAndroidDevices: () => NativeAndroidDeviceInfo[];
  connect: (
    selectedAndroidDevice?: NativeAndroidDeviceInfo | null,
    configOverride?: ThermalPrinterConfig
  ) => Promise<PrinterConnectionInfo>;
  disconnect: () => Promise<void>;
  reconnect: () => Promise<PrinterConnectionInfo>;
  hasInvoiceBeenPrinted: (invoiceId: string) => PrintedInvoiceRecord | null;
  printInvoice: (
    invoice: Invoice,
    receiptCfgOverride?: ReceiptConfig,
    allowReprint?: boolean
  ) => Promise<ThermalPrintResult>;
  printTestReceipt: () => Promise<ThermalPrintResult>;
}

const ThermalPrinterContext = createContext<ThermalPrinterContextValue | null>(null);

const PRINTED_RECORDS_KEY = 'bizbill_printed_invoices_v2';

function loadPrintedRecords(): Record<string, PrintedInvoiceRecord> {
  try {
    // Persist duplicate-print protection across app restarts and APK relaunches.
    const raw = localStorage.getItem(PRINTED_RECORDS_KEY) || sessionStorage.getItem('bizbill_printed_invoices_v1');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function savePrintedRecords(records: Record<string, PrintedInvoiceRecord>): void {
  try {
    // Keep a bounded history so long-running shops do not fill browser storage.
    const recent = Object.entries(records)
      .sort((a, b) => a[1].printedAt.localeCompare(b[1].printedAt))
      .slice(-500);
    localStorage.setItem(PRINTED_RECORDS_KEY, JSON.stringify(Object.fromEntries(recent)));
  } catch {
    // Printing must still succeed if local storage is unavailable or full.
  }
}

function computeCapabilities(): HardwareCapabilitiesSnapshot {
  return {
    serial: probeBrowserHardwareFeature('serial'),
    usb: probeBrowserHardwareFeature('usb'),
    bluetooth: probeBrowserHardwareFeature('bluetooth'),
    inEmbeddedIframe: isEmbeddedIframe(),
    isAndroid: isAndroidDevice(),
    hasAndroidNativeBridge: hasAndroidNativeHardwareBridge(),
    standaloneUrl: getStandaloneAppUrl(),
  };
}

interface ThermalPrinterProviderProps {
  tenant: Tenant;
  onPersistPrinterConfig: (next: ThermalPrinterConfig) => Promise<void>;
  children: React.ReactNode;
}

export const ThermalPrinterProvider: React.FC<ThermalPrinterProviderProps> = ({
  tenant,
  onPersistPrinterConfig,
  children,
}) => {
  const [info, setInfo] = useState<PrinterConnectionInfo>(() => thermalPrinterManager.getInfo());
  const [config, setConfig] = useState<ThermalPrinterConfig>(() => {
    const saved = {
      ...DEFAULT_THERMAL_PRINTER_CONFIG,
      ...(tenant.printerConfig || {}),
    };
    // In the installed Capacitor APK, always prefer the native Android bridge.
    // A saved browser-only WebUSB selection otherwise leaves Android users on
    // an unsupported transport even though the Kotlin bridge is present.
    if (hasAndroidNativeHardwareBridge()) {
      if (saved.connectionType !== 'wifi_lan') saved.connectionType = 'android_bridge';
    }
    return saved;
  });
  const [capabilities, setCapabilities] = useState<HardwareCapabilitiesSnapshot>(() =>
    computeCapabilities()
  );
  const [androidDevices, setAndroidDevices] = useState<NativeAndroidDeviceInfo[]>(() =>
    thermalPrinterManager.listAndroidNativeDevices()
  );
  const [printedInvoices, setPrintedInvoices] = useState<Record<string, PrintedInvoiceRecord>>(() =>
    loadPrintedRecords()
  );
  const [savingConfig, setSavingConfig] = useState(false);
  const autoConnectBusyRef = useRef(false);
  const autoConnectLastAttemptRef = useRef(0);
  // Keep scanning while the Android app is open. Reconnect the saved printer
  // automatically; a single direct USB Printer-Class device may be adopted on
  // first connection. Android's USB permission prompt is still controlled by OS.
  useEffect(() => {
    if (!hasAndroidNativeHardwareBridge()) return;
    if (config.connectionType !== 'android_bridge' && config.connectionType !== 'wifi_lan') return;
    if (config.connectionType === 'wifi_lan' && !config.printerIp.trim()) return;
    const scan = async () => {
      if (autoConnectBusyRef.current) return;
      if (thermalPrinterManager.getInfo().status !== 'disconnected' &&
          thermalPrinterManager.getInfo().status !== 'error') return;
      const now = Date.now();
      if (now - autoConnectLastAttemptRef.current < 12000) return;
      autoConnectLastAttemptRef.current = now;
      autoConnectBusyRef.current = true;
      try {
        let result: PrinterConnectionInfo;
        if (config.connectionType === 'wifi_lan') {
          result = await thermalPrinterManager.connect(config);
        } else {
          const devices = thermalPrinterManager.listAndroidNativeDevices();
          setAndroidDevices(devices);
          result = await thermalPrinterManager.autoConnectAndroidPrinter(config);
        }
        if (result.status === 'connected' && result.printerName) {
          const nextConfig: ThermalPrinterConfig = {
            ...config,
            connectionType: config.connectionType === 'wifi_lan' ? 'wifi_lan' : 'android_bridge',
            lastPrinterName: result.printerName,
            lastPrinterAddress: result.printerAddress || config.lastPrinterAddress,
          };
          setConfig(nextConfig);
          void onPersistPrinterConfig(nextConfig).catch(() => undefined);
        }
      } finally {
        autoConnectBusyRef.current = false;
      }
    };
    const handleUsbAttach = () => void scan();
    window.addEventListener('__bizbillUsbDeviceChanged', handleUsbAttach);
    window.addEventListener('online', handleUsbAttach);
    document.addEventListener('visibilitychange', handleUsbAttach);
    void scan();
    const timer = window.setInterval(() => void scan(), 12000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('__bizbillUsbDeviceChanged', handleUsbAttach);
      window.removeEventListener('online', handleUsbAttach);
      document.removeEventListener('visibilitychange', handleUsbAttach);
    };
  }, [config, onPersistPrinterConfig, tenant.id]);

  // Sync printer config when tenant switches. On Android, migrate any
  // legacy browser-only selection to the native Kotlin bridge here as well;
  // otherwise this effect can overwrite the native choice made at startup.
  useEffect(() => {
    const next: ThermalPrinterConfig = {
      ...DEFAULT_THERMAL_PRINTER_CONFIG,
      ...(tenant.printerConfig || {}),
    };
    const nativeBridgeAvailable = hasAndroidNativeHardwareBridge();
    if (nativeBridgeAvailable) {
      if (next.connectionType !== 'wifi_lan') next.connectionType = 'android_bridge';
    }
    setConfig(next);
    if (nativeBridgeAvailable && next.connectionType !== tenant.printerConfig?.connectionType) {
      void onPersistPrinterConfig(next).catch(() => {
        // The active in-memory config remains native; retry on next explicit save.
      });
    }
  }, [tenant.id, tenant.printerConfig, onPersistPrinterConfig]);

  // Subscribe to real hardware connection status updates
  useEffect(() => {
    return thermalPrinterManager.subscribe((next) => {
      setInfo(next);
      setCapabilities(computeCapabilities());
    });
  }, []);

  const refreshCapabilities = useCallback(() => {
    setCapabilities(computeCapabilities());
  }, []);

  const refreshAndroidDevices = useCallback(() => {
    const list = thermalPrinterManager.listAndroidNativeDevices();
    setAndroidDevices(list);
    return list;
  }, []);

  const updateConfig = useCallback((patch: Partial<ThermalPrinterConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const saveConfig = useCallback(
    async (configOverride?: ThermalPrinterConfig) => {
      const target = configOverride || config;
      setSavingConfig(true);
      try {
        await onPersistPrinterConfig(target);
      } finally {
        setSavingConfig(false);
      }
    },
    [config, onPersistPrinterConfig]
  );

  const connect = useCallback(
    async (
      selectedAndroidDevice?: NativeAndroidDeviceInfo | null,
      configOverride?: ThermalPrinterConfig
    ) => {
      const effectiveCfg = configOverride || config;
      const result = await thermalPrinterManager.connect(effectiveCfg, selectedAndroidDevice);
      setCapabilities(computeCapabilities());

      if (result.status === 'connected' && result.printerName) {
        const nextCfg: ThermalPrinterConfig = {
          ...effectiveCfg,
          lastPrinterName: result.printerName,
          lastPrinterAddress: result.printerAddress || effectiveCfg.lastPrinterAddress,
        };
        setConfig(nextCfg);
      }
      return result;
    },
    [config]
  );

  const disconnect = useCallback(async () => {
    await thermalPrinterManager.disconnect();
  }, []);

  const reconnect = useCallback(async () => {
    const res = await thermalPrinterManager.reconnect(config);
    setCapabilities(computeCapabilities());
    return res;
  }, [config]);

  const hasInvoiceBeenPrinted = useCallback(
    (invoiceId: string) => {
      return printedInvoices[invoiceId] || null;
    },
    [printedInvoices]
  );

  const printInvoice = useCallback(
    async (
      invoice: Invoice,
      receiptCfgOverride?: ReceiptConfig,
      allowReprint = false
    ): Promise<ThermalPrintResult> => {
      const now = new Date().toISOString();

      // Prevent accidental duplicate invoice printing unless explicitly confirmed
      const existing = printedInvoices[invoice.id];
      if (existing && !allowReprint) {
        return {
          ok: false,
          bytesSent: 0,
          transport: info.transport,
          printerName: info.printerName,
          transmittedAt: now,
          confirmationLevel: 'failed',
          message: `Duplicate print prevented: Invoice ${invoice.invoiceNumber} was already transmitted to ${existing.printerName}. Confirm Reprint if you intentionally need another copy.`,
          error: 'DUPLICATE_PRINT_GUARD',
        };
      }

      if (info.status !== 'connected' || !info.transport) {
        return {
          ok: false,
          bytesSent: 0,
          transport: null,
          printerName: null,
          transmittedAt: now,
          confirmationLevel: 'failed',
          message:
            'No physical thermal printer is connected. Connect your 58mm/80mm printer in Settings → Thermal Printer before printing.',
          error: 'PRINTER_DISCONNECTED',
        };
      }

      const bytes = await buildInvoiceEscPosBytes(
        invoice,
        tenant,
        config,
        receiptCfgOverride || tenant.receiptConfig
      );
      const res = await thermalPrinterManager.sendRawEscPos(bytes, config);

      // ONLY record invoice as printed after transport accepted the print job cleanly
      if (res.ok) {
        setPrintedInvoices((prev) => {
          const prevRec = prev[invoice.id];
          const updated: Record<string, PrintedInvoiceRecord> = {
            ...prev,
            [invoice.id]: {
              invoiceId: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              printedAt: res.transmittedAt,
              printerName: res.printerName || 'Thermal Printer',
              bytesSent: res.bytesSent,
              printCount: (prevRec?.printCount || 0) + 1,
            },
          };
          savePrintedRecords(updated);
          return updated;
        });
      }

      return res;
    },
    [config, info.printerName, info.status, info.transport, printedInvoices, tenant]
  );

  const printTestReceipt = useCallback(async (): Promise<ThermalPrintResult> => {
    const now = new Date().toISOString();
    if (info.status !== 'connected' || !info.transport) {
      return {
        ok: false,
        bytesSent: 0,
        transport: null,
        printerName: null,
        transmittedAt: now,
        confirmationLevel: 'failed',
        message: 'Connect a real physical thermal printer first before sending a test print.',
        error: 'PRINTER_DISCONNECTED',
      };
    }

    const bytes = await buildTestReceiptEscPosBytes(
      tenant,
      config,
      info.printerName || 'Thermal Printer'
    );
    return thermalPrinterManager.sendRawEscPos(bytes, config);
  }, [config, info.printerName, info.status, info.transport, tenant]);

  const value = useMemo<ThermalPrinterContextValue>(
    () => ({
      info,
      config,
      capabilities,
      androidDevices,
      printedInvoices,
      savingConfig,
      updateConfig,
      saveConfig,
      refreshCapabilities,
      refreshAndroidDevices,
      connect,
      disconnect,
      reconnect,
      hasInvoiceBeenPrinted,
      printInvoice,
      printTestReceipt,
    }),
    [
      info,
      config,
      capabilities,
      androidDevices,
      printedInvoices,
      savingConfig,
      updateConfig,
      saveConfig,
      refreshCapabilities,
      refreshAndroidDevices,
      connect,
      disconnect,
      reconnect,
      hasInvoiceBeenPrinted,
      printInvoice,
      printTestReceipt,
    ]
  );

  return (
    <ThermalPrinterContext.Provider value={value}>{children}</ThermalPrinterContext.Provider>
  );
};

export function useThermalPrinter(): ThermalPrinterContextValue {
  const ctx = useContext(ThermalPrinterContext);
  if (!ctx) {
    throw new Error('useThermalPrinter must be used within a ThermalPrinterProvider');
  }
  return ctx;
}
