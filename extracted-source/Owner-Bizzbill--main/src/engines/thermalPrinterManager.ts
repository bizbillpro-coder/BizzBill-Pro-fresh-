/**
 * Real Physical Thermal Printer Transport Manager.
 *
 * Strictly manages REAL hardware connections — NEVER creates simulated or fake connections,
 * NEVER marks status as "connected" until a real hardware/socket/bridge handshake succeeds,
 * and NEVER claims printing succeeded unless every byte was accepted by the transport.
 *
 * Supported Real Transports:
 *  1. web_bluetooth  — BLE GATT thermal printers (with MTU-safe chunking & live disconnect detection)
 *  2. web_usb        — Direct USB ESC/POS printers (Printer Class 7 / thermal vendor IDs)
 *  3. web_serial     — USB-Serial / Virtual COM / Desktop Bluetooth SPP COM ports
 *  4. wifi_lan       — Wi-Fi/Ethernet ESC/POS printers on TCP:9100 via the native Android TCP socket
 *  5. android_bridge — Android Bluetooth Classic (SPP) & USB-Serial via:
 *                      a) Native Kotlin WebView Bridge (`window.BizBillAndroidHardware`)
 *                      b) Native TCP socket for Wi-Fi/LAN ESC/POS printers
 */

import {
  classifyHardwareError,
  getAndroidNativeBridge,
  probeBrowserHardwareFeature,
  type NativeAndroidDeviceInfo,
} from './hardwarePermissions';
import type { ThermalConnectionType, ThermalPrinterConfig } from '../types';

export type ThermalPrinterStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'printing'
  | 'error';

export interface PrinterConnectionInfo {
  status: ThermalPrinterStatus;
  transport: ThermalConnectionType | null;
  printerName: string | null;
  printerAddress: string | null;
  detailMessage: string;
  lastError: string | null;
  recommendedAlternative: string | null;
  connectedAt: string | null;
}

export interface ThermalPrintResult {
  ok: boolean;
  bytesSent: number;
  transport: ThermalConnectionType | null;
  printerName: string | null;
  transmittedAt: string;
  confirmationLevel: 'transport_accepted' | 'bridge_acknowledged' | 'failed';
  message: string;
  error?: string;
}

type StatusListener = (info: PrinterConnectionInfo) => void;

// Standard & widely used BLE Thermal Printer GATT service UUIDs
const BLE_PRINTER_SERVICE_UUIDS: (string | number)[] = [
  '000018f0-0000-1000-8000-00805f9b34fb', // Generic BLE POS thermal printer service
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Star / Generic POS BLE service
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip ISSC transparent UART
  '0000ff00-0000-1000-8000-00805f9b34fb', // Generic 0xFF00 printer service
  '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 / Generic BLE UART
  '0000ae30-0000-1000-8000-00805f9b34fb', // Cat/Mini BLE thermal printers
  '0000fee7-0000-1000-8000-00805f9b34fb',
  0x18f0,
  0xff00,
  0xffe0,
];

// Common USB thermal receipt printer Vendor IDs + USB Printer Class (0x07)
const WEBUSB_PRINTER_FILTERS = [
  { classCode: 7 }, // Standard USB Printer Class
  { vendorId: 0x04b8 }, // Epson
  { vendorId: 0x0519 }, // Star Micronics
  { vendorId: 0x1504 }, // Bixolon
  { vendorId: 0x1d90 }, // Citizen
  { vendorId: 0x0dd4 }, // Custom Engineering
  { vendorId: 0x0416 }, // Winbond / Generic POS-58/80
  { vendorId: 0x0483 }, // STMicro / Generic POS-58/80
  { vendorId: 0x28e9 }, // GD32 / Xprinter / Rugtek
  { vendorId: 0x0fe6 }, // ICS Advent / Generic 58mm
  { vendorId: 0x1fc9 }, // NXP / Thermal printers
  { vendorId: 0x0525 }, // Netchip / Thermal POS
  { vendorId: 0x6868 }, // Generic 58mm thermal
  { vendorId: 0x1a86 }, // QinHeng CH340 USB-Serial printers
  { vendorId: 0x067b }, // Prolific PL2303
];

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function validatePrivateLanHost(host: string): boolean {
  const trimmed = (host || '').trim();
  // Match IPv4 private LAN ranges (10.x.x.x, 172.16-31.x.x, 192.168.x.x) or local mDNS (.local)
  const ipv4Match = trimmed.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b, c, d] = ipv4Match.slice(1).map((n) => parseInt(n, 10));
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    return false;
  }
  return /^[a-zA-Z0-9-]+\.local$/i.test(trimmed);
}


class ThermalPrinterManager {
  private info: PrinterConnectionInfo = {
    status: 'disconnected',
    transport: null,
    printerName: null,
    printerAddress: null,
    detailMessage: 'No thermal printer connected.',
    lastError: null,
    recommendedAlternative: null,
    connectedAt: null,
  };

  private listeners = new Set<StatusListener>();
  private isSending = false;

  // Active live hardware handles
  private bleDevice: any = null;
  private bleWriteChar: any = null;
  private bleWriteWithResponse = false;

  private usbDevice: any = null;
  private usbInterfaceNum = 0;
  private usbOutEndpoint = 1;

  private serialPort: any = null;
  private activeConfig: ThermalPrinterConfig | null = null;

  constructor() {
    // Register USB physical unplug listener if browser supports WebUSB
    if (typeof navigator !== 'undefined' && 'usb' in navigator) {
      try {
        (navigator as any).usb.addEventListener('disconnect', (evt: any) => {
          if (this.usbDevice && evt?.device === this.usbDevice) {
            this.usbDevice = null;
            this.updateInfo({
              status: 'disconnected',
              transport: null,
              printerName: null,
              printerAddress: null,
              detailMessage: 'USB thermal printer was unplugged.',
              lastError: 'USB device physically disconnected.',
              recommendedAlternative: null,
              connectedAt: null,
            });
          }
        });
      } catch {
        // Ignore if permissions policy restricts navigator.usb events
      }
    }

    // Listen for real native Kotlin bridge disconnect events
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__bizbillNativePrinterDisconnected = (
        reason?: string
      ) => {
        if (this.info.transport === 'android_bridge' || this.info.transport === 'wifi_lan') {
          this.updateInfo({
            status: 'disconnected',
            transport: null,
            printerName: null,
            printerAddress: null,
            detailMessage: reason || 'Android Bluetooth/USB printer disconnected.',
            lastError: reason || 'Native Android printer connection closed.',
            recommendedAlternative: null,
            connectedAt: null,
          });
        }
      };
    }
  }

  getInfo(): PrinterConnectionInfo {
    return { ...this.info };
  }

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    listener(this.getInfo());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private updateInfo(next: Partial<PrinterConnectionInfo>): void {
    this.info = { ...this.info, ...next };
    const snap = this.getInfo();
    this.listeners.forEach((fn) => fn(snap));
  }

  /**
   * Lists real paired Bluetooth Classic SPP & USB-Serial devices when running inside
   * our Android Native Kotlin WebView Bridge (`window.BizBillAndroidHardware`).
   */
  listAndroidNativeDevices(): NativeAndroidDeviceInfo[] {
    const bridge = getAndroidNativeBridge();
    if (!bridge) return [];
    const results: NativeAndroidDeviceInfo[] = [];
    try {
      if (bridge.listBluetoothPrinters) {
        const parsed = JSON.parse(bridge.listBluetoothPrinters() || '[]');
        if (Array.isArray(parsed)) results.push(...parsed);
      }
    } catch {
      // ignore malformed JSON
    }
    try {
      if (bridge.listUsbSerialDevices) {
        const parsed = JSON.parse(bridge.listUsbSerialDevices() || '[]');
        if (Array.isArray(parsed)) results.push(...parsed);
      }
    } catch {
      // ignore
    }
    try {
      if (bridge.listUsbPrinterDevices) {
        const parsed = JSON.parse(bridge.listUsbPrinterDevices() || '[]');
        if (Array.isArray(parsed)) results.push(...parsed);
      }
    } catch {
      // ignore malformed direct USB printer list
    }
    return results;
  }

  /**
   * Connects to a real physical thermal printer using the chosen transport.
   * Strictly verifies the connection before setting status to 'connected'.
   */
  async connect(
    config: ThermalPrinterConfig,
    selectedAndroidDevice?: NativeAndroidDeviceInfo | null
  ): Promise<PrinterConnectionInfo> {
    await this.disconnect(true);
    this.activeConfig = config;

    switch (config.connectionType) {
      case 'web_bluetooth':
        return this.connectWebBluetooth(config);
      case 'web_usb':
        return this.connectWebUsb();
      case 'web_serial':
        return this.connectWebSerial(config);
      case 'wifi_lan':
        return this.connectWifiLan(config);
      case 'android_bridge':
        return this.connectAndroidBridge(config, selectedAndroidDevice);
      default:
        this.updateInfo({
          status: 'error',
          lastError: 'Unsupported printer connection method.',
          detailMessage: 'Select a valid thermal printer connection method.',
        });
        return this.getInfo();
    }
  }

  /**
   * Background Android discovery: reconnects to the saved printer automatically.
   * On first use it may auto-select a single directly attached USB Printer-Class
   * device. It deliberately does not guess between multiple devices or pair with
   * arbitrary Bluetooth accessories.
   */
  async autoConnectAndroidPrinter(config: ThermalPrinterConfig): Promise<PrinterConnectionInfo> {
    if (this.info.status === 'connected' || this.info.status === 'connecting' || this.info.status === 'printing') {
      return this.getInfo();
    }
    const bridge = getAndroidNativeBridge();
    if (!bridge?.connectPrinter) return this.getInfo();

    const devices = this.listAndroidNativeDevices();
    let target = config.lastPrinterAddress
      ? devices.find((device) => device.address === config.lastPrinterAddress) || null
      : null;

    if (!target) {
      const directUsb = devices.filter((device) => device.transport === 'usb_printer');
      if (directUsb.length === 1) target = directUsb[0];
    }
    if (!target) {
      const namedBluetooth = devices.filter((device) =>
        device.transport === 'bluetooth_spp' &&
        /printer|pos|receipt|thermal|tvs|xprinter|epson|bixolon|rpp/i.test(device.name || '')
      );
      if (namedBluetooth.length === 1) target = namedBluetooth[0];
    }
    if (!target) {
      const namedUsbSerial = devices.filter((device) =>
        device.transport === 'usb_serial' &&
        /printer|pos|receipt|thermal|tvs|xprinter|epson|bixolon/i.test(device.name || '')
      );
      if (namedUsbSerial.length === 1) target = namedUsbSerial[0];
    }
    if (!target) return this.getInfo();

    const androidConfig: ThermalPrinterConfig = {
      ...config,
      connectionType: 'android_bridge',
    };
    return this.connect(androidConfig, target);
  }

  /**
   * Reconnects to the last paired device/endpoint if available.
   */
  async reconnect(config: ThermalPrinterConfig): Promise<PrinterConnectionInfo> {
    if (config.connectionType === 'web_bluetooth' && this.bleDevice) {
      return this.connectBleDeviceHandle(this.bleDevice, config);
    }
    return this.connect(config);
  }

  private async connectWebBluetooth(config: ThermalPrinterConfig): Promise<PrinterConnectionInfo> {
    const probe = probeBrowserHardwareFeature('bluetooth');
    if (!probe.usable) {
      this.updateInfo({
        status: 'error',
        transport: null,
        printerName: null,
        printerAddress: null,
        detailMessage: probe.reason,
        lastError: probe.reason,
        recommendedAlternative: probe.recommendedAlternative,
        connectedAt: null,
      });
      return this.getInfo();
    }

    this.updateInfo({
      status: 'connecting',
      detailMessage: 'Opening Bluetooth Low Energy (BLE) printer picker...',
      lastError: null,
      recommendedAlternative: null,
    });

    try {
      const bt = (navigator as any).bluetooth;
      const device = await bt.requestDevice({
        acceptAllDevices: true,
        optionalServices: BLE_PRINTER_SERVICE_UUIDS,
      });
      return await this.connectBleDeviceHandle(device, config);
    } catch (err) {
      const classified = classifyHardwareError('bluetooth', err);
      const classicHint =
        classified.kind === 'user_cancelled'
          ? 'If your Bluetooth printer did not appear in the list, it likely uses Bluetooth Classic (SPP) rather than BLE. On Android, use the "Android Bluetooth Classic Bridge" option.'
          : classified.recommendedAlternative || null;
      this.updateInfo({
        status: classified.kind === 'user_cancelled' ? 'disconnected' : 'error',
        transport: null,
        printerName: null,
        printerAddress: null,
        detailMessage: classified.message,
        lastError: classified.message,
        recommendedAlternative: classicHint,
        connectedAt: null,
      });
      return this.getInfo();
    }
  }

  private async connectBleDeviceHandle(
    device: any,
    _config: ThermalPrinterConfig
  ): Promise<PrinterConnectionInfo> {
    try {
      this.updateInfo({
        status: 'connecting',
        detailMessage: `Connecting to BLE GATT server on ${device.name || 'Bluetooth Printer'}...`,
        lastError: null,
      });

      const server = await device.gatt.connect();
      const services = await server.getPrimaryServices();

      let writableChar: any = null;
      let useWriteWithResponse = false;

      for (const svc of services) {
        try {
          const chars = await svc.getCharacteristics();
          for (const ch of chars) {
            if (ch.properties?.writeWithoutResponse) {
              writableChar = ch;
              useWriteWithResponse = false;
              break;
            }
            if (ch.properties?.write && !writableChar) {
              writableChar = ch;
              useWriteWithResponse = true;
            }
          }
          if (writableChar && !useWriteWithResponse) break;
        } catch {
          // Some GATT services are read-protected; continue checking others
        }
      }

      if (!writableChar) {
        try {
          device.gatt.disconnect();
        } catch {
          // ignore
        }
        const msg = `Connected to "${device.name || 'device'}", but no writable ESC/POS BLE GATT characteristic was found. Many generic thermal printers use Bluetooth Classic (SPP) instead of BLE.`;
        this.updateInfo({
          status: 'error',
          transport: null,
          printerName: null,
          printerAddress: null,
          detailMessage: msg,
          lastError: msg,
          recommendedAlternative:
            'On Android phones, switch to "Android Bluetooth Classic (SPP) Bridge" to print to standard Bluetooth Classic thermal printers.',
          connectedAt: null,
        });
        return this.getInfo();
      }

      this.bleDevice = device;
      this.bleWriteChar = writableChar;
      this.bleWriteWithResponse = useWriteWithResponse;

      device.addEventListener('gattserverdisconnected', () => {
        if (this.bleDevice === device) {
          this.bleWriteChar = null;
          this.updateInfo({
            status: 'disconnected',
            transport: null,
            printerName: null,
            printerAddress: null,
            detailMessage: `BLE printer "${device.name || 'Thermal Printer'}" disconnected.`,
            lastError: 'Bluetooth connection lost. Power on the printer and click Reconnect.',
            recommendedAlternative: null,
            connectedAt: null,
          });
        }
      });

      this.updateInfo({
        status: 'connected',
        transport: 'web_bluetooth',
        printerName: device.name || 'BLE Thermal Printer',
        printerAddress: device.id || '',
        detailMessage: `Connected via Web Bluetooth (BLE GATT) to ${device.name || 'BLE Thermal Printer'}.`,
        lastError: null,
        recommendedAlternative: null,
        connectedAt: new Date().toISOString(),
      });
      return this.getInfo();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to establish BLE GATT connection.';
      this.updateInfo({
        status: 'error',
        transport: null,
        printerName: null,
        printerAddress: null,
        detailMessage: msg,
        lastError: msg,
        recommendedAlternative:
          'Verify the printer is powered on and within range, or use Android Bluetooth Classic Bridge for SPP printers.',
        connectedAt: null,
      });
      return this.getInfo();
    }
  }

  private async connectWebUsb(): Promise<PrinterConnectionInfo> {
    const probe = probeBrowserHardwareFeature('usb');
    if (!probe.usable) {
      this.updateInfo({
        status: 'error',
        transport: null,
        printerName: null,
        printerAddress: null,
        detailMessage: probe.reason,
        lastError: probe.reason,
        recommendedAlternative: probe.recommendedAlternative,
        connectedAt: null,
      });
      return this.getInfo();
    }

    this.updateInfo({
      status: 'connecting',
      detailMessage: 'Opening USB thermal printer selector...',
      lastError: null,
      recommendedAlternative: null,
    });

    try {
      const usb = (navigator as any).usb;
      const device = await usb.requestDevice({ filters: WEBUSB_PRINTER_FILTERS });
      await device.open();

      if (!device.configuration) {
        await device.selectConfiguration(1);
      }

      // Locate real Bulk OUT endpoint on a Printer Class (7) or Vendor-Specific (255) interface
      let foundInterface = -1;
      let foundAlt = 0;
      let foundEndpoint = -1;

      for (const iface of device.configuration.interfaces || []) {
        for (const alt of iface.alternates || []) {
          const outEp = (alt.endpoints || []).find(
            (ep: any) => ep.direction === 'out' && ep.type === 'bulk'
          );
          if (outEp) {
            foundInterface = iface.interfaceNumber;
            foundAlt = alt.alternateSetting || 0;
            foundEndpoint = outEp.endpointNumber;
            if (alt.interfaceClass === 7) break;
          }
        }
        if (foundInterface >= 0) break;
      }

      if (foundInterface < 0 || foundEndpoint < 0) {
        await device.close();
        const msg =
          'Selected USB device does not expose a Bulk OUT printer endpoint. Check if it is a USB-Serial adapter instead.';
        this.updateInfo({
          status: 'error',
          transport: null,
          printerName: null,
          printerAddress: null,
          detailMessage: msg,
          lastError: msg,
          recommendedAlternative: 'Try "USB / Virtual COM (Web Serial)" or Android Native USB-Serial Bridge.',
          connectedAt: null,
        });
        return this.getInfo();
      }

      await device.claimInterface(foundInterface);
      if (foundAlt > 0) {
        await device.selectAlternateInterface(foundInterface, foundAlt);
      }

      this.usbDevice = device;
      this.usbInterfaceNum = foundInterface;
      this.usbOutEndpoint = foundEndpoint;

      const label =
        [device.manufacturerName, device.productName].filter(Boolean).join(' ') ||
        `USB Printer (VID:${device.vendorId?.toString(16)})`;

      this.updateInfo({
        status: 'connected',
        transport: 'web_usb',
        printerName: label,
        printerAddress: `USB ${device.vendorId?.toString(16)}:${device.productId?.toString(16)} EP${foundEndpoint}`,
        detailMessage: `Connected via WebUSB to ${label}.`,
        lastError: null,
        recommendedAlternative: null,
        connectedAt: new Date().toISOString(),
      });
      return this.getInfo();
    } catch (err) {
      const classified = classifyHardwareError('usb', err);
      this.updateInfo({
        status: classified.kind === 'user_cancelled' ? 'disconnected' : 'error',
        transport: null,
        printerName: null,
        printerAddress: null,
        detailMessage: classified.message,
        lastError: classified.message,
        recommendedAlternative: classified.recommendedAlternative || null,
        connectedAt: null,
      });
      return this.getInfo();
    }
  }

  private async connectWebSerial(config: ThermalPrinterConfig): Promise<PrinterConnectionInfo> {
    const probe = probeBrowserHardwareFeature('serial');
    if (!probe.usable) {
      this.updateInfo({
        status: 'error',
        transport: null,
        printerName: null,
        printerAddress: null,
        detailMessage: probe.reason,
        lastError: probe.reason,
        recommendedAlternative: probe.recommendedAlternative,
        connectedAt: null,
      });
      return this.getInfo();
    }

    this.updateInfo({
      status: 'connecting',
      detailMessage: 'Waiting for Serial / Virtual COM port selection...',
      lastError: null,
      recommendedAlternative: null,
    });

    try {
      const serial = (navigator as any).serial;
      const port = await serial.requestPort();
      await port.open({
        baudRate: config.baudRate || 9600,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
      });

      if (!port.writable) {
        await port.close();
        throw new Error('Selected serial port is not writable.');
      }

      this.serialPort = port;
      const portInfo = typeof port.getInfo === 'function' ? port.getInfo() : {};
      const label = portInfo?.usbVendorId
        ? `Serial Thermal Printer (USB ${portInfo.usbVendorId.toString(16)}:${(portInfo.usbProductId || 0).toString(16)})`
        : `Serial / COM Thermal Printer (${config.baudRate || 9600} baud)`;

      port.addEventListener?.('disconnect', () => {
        if (this.serialPort === port) {
          this.serialPort = null;
          this.updateInfo({
            status: 'disconnected',
            transport: null,
            printerName: null,
            printerAddress: null,
            detailMessage: 'Serial thermal printer disconnected.',
            lastError: 'Serial port physically disconnected.',
            recommendedAlternative: null,
            connectedAt: null,
          });
        }
      });

      this.updateInfo({
        status: 'connected',
        transport: 'web_serial',
        printerName: label,
        printerAddress: `${config.baudRate || 9600} baud`,
        detailMessage: `Connected via Web Serial to ${label}.`,
        lastError: null,
        recommendedAlternative: null,
        connectedAt: new Date().toISOString(),
      });
      return this.getInfo();
    } catch (err) {
      const classified = classifyHardwareError('serial', err);
      this.updateInfo({
        status: classified.kind === 'user_cancelled' ? 'disconnected' : 'error',
        transport: null,
        printerName: null,
        printerAddress: null,
        detailMessage: classified.message,
        lastError: classified.message,
        recommendedAlternative: classified.recommendedAlternative || null,
        connectedAt: null,
      });
      return this.getInfo();
    }
  }

  private async connectWifiLan(config: ThermalPrinterConfig): Promise<PrinterConnectionInfo> {
    if (!validatePrivateLanHost(config.printerIp)) {
      const msg = 'Enter a valid local LAN IPv4 address (192.168.x.x, 10.x.x.x, 172.16-31.x.x) or .local printer hostname.';
      this.updateInfo({ status: 'error', transport: null, printerName: null, printerAddress: null,
        detailMessage: msg, lastError: msg, recommendedAlternative: null, connectedAt: null });
      return this.getInfo();
    }
    const port = Math.max(1, Math.min(65535, Math.floor(config.printerPort || 9100)));
    const bridge = getAndroidNativeBridge();
    if (bridge?.connectNetworkPrinter) {
      this.updateInfo({ status: 'connecting', detailMessage: `Connecting directly to ${config.printerIp}:${port} from BizBill Pro...`, lastError: null });
      try {
        const parsed = JSON.parse(bridge.connectNetworkPrinter(config.printerIp.trim(), port) || '{}');
        if (!parsed.ok) throw new Error(parsed.error || 'Native network printer connection failed.');
        this.updateInfo({ status: 'connected', transport: 'wifi_lan',
          printerName: parsed.name || `Wi-Fi/LAN Printer (${config.printerIp}:${port})`,
          printerAddress: parsed.address || `${config.printerIp}:${port}`,
          detailMessage: 'Connected directly from BizBill Pro to the ESC/POS network printer.',
          lastError: null, recommendedAlternative: null, connectedAt: new Date().toISOString() });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not connect to network printer.';
        this.updateInfo({ status: 'error', transport: null, printerName: null, printerAddress: null,
          detailMessage: msg, lastError: msg,
          recommendedAlternative: 'Check that the phone and printer are on the same Wi-Fi network and that the printer supports raw ESC/POS TCP printing on the configured port.', connectedAt: null });
      }
      return this.getInfo();
    }
    const msg = 'Direct Wi-Fi/LAN printing requires the BizBill Pro Android APK native bridge. Browser-only TCP printing is blocked by browser security.';
    this.updateInfo({ status: 'error', transport: null, printerName: null, printerAddress: null,
      detailMessage: msg, lastError: msg,
      recommendedAlternative: 'Use the BizBill Pro Android APK for direct Wi-Fi/LAN printing. No third-party print app is used.', connectedAt: null });
    return this.getInfo();
  }

  private async connectAndroidBridge(
    _config: ThermalPrinterConfig,
    selectedDevice?: NativeAndroidDeviceInfo | null
  ): Promise<PrinterConnectionInfo> {
    const bridge = getAndroidNativeBridge();
    if (!bridge?.connectPrinter) {
      const msg = 'BizBill Pro native Android printer bridge is not available. Install and open the BizBill Pro APK.';
      this.updateInfo({ status: 'error', transport: null, printerName: null, printerAddress: null,
        detailMessage: msg, lastError: msg, recommendedAlternative: 'Thermal Bluetooth SPP and USB/OTG printing require the BizBill Pro Android APK.', connectedAt: null });
      return this.getInfo();
    }
    const targetAddress = selectedDevice?.address || this.activeConfig.lastPrinterAddress;
    const targetTransport = selectedDevice?.transport || 'bluetooth_spp';
    if (!targetAddress) {
      const msg = 'Select a paired Bluetooth Classic or attached USB printer first.';
      this.updateInfo({ status: 'error', transport: null, printerName: null, printerAddress: null,
        detailMessage: msg, lastError: msg, recommendedAlternative: 'Tap Refresh Devices and select the printer.', connectedAt: null });
      return this.getInfo();
    }
    this.updateInfo({ status: 'connecting', detailMessage: `Connecting directly to ${selectedDevice?.name || targetAddress}...`, lastError: null });
    try {
      const parsed = JSON.parse(bridge.connectPrinter(targetTransport, targetAddress, this.activeConfig.baudRate || 9600) || '{}');
      if (!parsed.ok) throw new Error(parsed.error || 'Native printer connection failed.');
      this.updateInfo({ status: 'connected', transport: 'android_bridge',
        printerName: parsed.name || selectedDevice?.name || `Android Printer (${targetAddress})`,
        printerAddress: targetAddress, detailMessage: `Connected directly through BizBill Pro native ${targetTransport}.`,
        lastError: null, recommendedAlternative: null, connectedAt: new Date().toISOString() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Android native printer connection failed.';
      this.updateInfo({ status: 'error', transport: null, printerName: null, printerAddress: null,
        detailMessage: msg, lastError: msg, recommendedAlternative: 'Check printer power, pairing, USB permissions and cable.', connectedAt: null });
    }
    return this.getInfo();
  }

  /**
   * Disconnects the active physical printer transport cleanly.
   */
  async disconnect(silent = false): Promise<void> {
    try {
      if (this.bleDevice?.gatt?.connected) {
        this.bleDevice.gatt.disconnect();
      }
    } catch {
      // ignore
    }
    this.bleWriteChar = null;

    try {
      if (this.usbDevice) {
        await this.usbDevice.releaseInterface(this.usbInterfaceNum).catch(() => undefined);
        await this.usbDevice.close().catch(() => undefined);
      }
    } catch {
      // ignore
    }
    this.usbDevice = null;

    try {
      if (this.serialPort) {
        await this.serialPort.close().catch(() => undefined);
      }
    } catch {
      // ignore
    }
    this.serialPort = null;


    try {
      const bridge = getAndroidNativeBridge();
      if (bridge?.disconnectPrinter && (this.info.transport === 'android_bridge' || this.info.transport === 'wifi_lan')) {
        bridge.disconnectPrinter();
      }
    } catch {
      // ignore
    }

    if (!silent) {
      this.updateInfo({
        status: 'disconnected',
        transport: null,
        printerName: null,
        printerAddress: null,
        detailMessage: 'Printer disconnected.',
        lastError: null,
        recommendedAlternative: null,
        connectedAt: null,
      });
    }
  }

  /**
   * Transmits raw ESC/POS bytes to the currently connected real physical printer.
   * Rejects immediately with a genuine error if disconnected or if transport write fails.
   */
  async sendRawEscPos(
    bytes: Uint8Array,
    configOverride?: ThermalPrinterConfig
  ): Promise<ThermalPrintResult> {
    const cfg = configOverride || this.activeConfig;
    const now = new Date().toISOString();

    if (this.isSending) {
      return {
        ok: false,
        bytesSent: 0,
        transport: this.info.transport,
        printerName: this.info.printerName,
        transmittedAt: now,
        confirmationLevel: 'failed',
        message: 'A print job is already in progress. Wait for it to finish.',
        error: 'Print job busy',
      };
    }

    if (this.info.status !== 'connected' || !this.info.transport) {
      return {
        ok: false,
        bytesSent: 0,
        transport: null,
        printerName: null,
        transmittedAt: now,
        confirmationLevel: 'failed',
        message: 'Thermal printer is disconnected. Connect a real 58mm/80mm printer in Settings → Thermal Printer before printing.',
        error: 'Printer disconnected',
      };
    }

    this.isSending = true;
    const transport = this.info.transport;
    const printerName = this.info.printerName || 'Thermal Printer';
    this.updateInfo({ status: 'printing', detailMessage: `Transmitting ${bytes.length} ESC/POS bytes to ${printerName}...` });

    try {
      if (transport === 'web_bluetooth') {
        if (!this.bleDevice?.gatt?.connected || !this.bleWriteChar) {
          throw new Error('Bluetooth GATT connection is no longer active. Reconnect printer.');
        }

        let chunkSize = Math.max(20, Math.min(512, cfg?.bleChunkSize || 100));
        const delayMs = Math.max(5, Math.min(150, cfg?.bleChunkDelayMs || 25));
        let offset = 0;

        while (offset < bytes.length) {
          const slice = bytes.slice(offset, offset + chunkSize);
          try {
            if (this.bleWriteWithResponse && typeof this.bleWriteChar.writeValueWithResponse === 'function') {
              await this.bleWriteChar.writeValueWithResponse(slice);
            } else if (typeof this.bleWriteChar.writeValueWithoutResponse === 'function') {
              await this.bleWriteChar.writeValueWithoutResponse(slice);
            } else {
              await this.bleWriteChar.writeValue(slice);
            }
            offset += slice.length;
            if (offset < bytes.length) await sleep(delayMs);
          } catch (writeErr) {
            // Auto-reduce MTU chunk size to 20 bytes if BLE printer rejects larger packet
            if (chunkSize > 20) {
              chunkSize = 20;
              continue;
            }
            throw writeErr;
          }
        }
      } else if (transport === 'web_usb') {
        if (!this.usbDevice || !this.usbDevice.opened) {
          throw new Error('USB printer handle is closed. Reconnect USB printer.');
        }
        const chunkSize = 4096;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          const slice = bytes.slice(offset, offset + chunkSize);
          const transfer = await this.usbDevice.transferOut(this.usbOutEndpoint, slice);
          if (!transfer || transfer.status !== 'ok') {
            throw new Error(`USB transfer failed with status: ${transfer?.status || 'unknown'}`);
          }
        }
      } else if (transport === 'web_serial') {
        if (!this.serialPort?.writable) {
          throw new Error('Serial port is no longer writable. Reconnect printer.');
        }
        const writer = this.serialPort.writable.getWriter();
        try {
          const chunkSize = 512;
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            await writer.write(bytes.slice(offset, offset + chunkSize));
            if (offset + chunkSize < bytes.length) await sleep(10);
          }
        } finally {
          writer.releaseLock();
        }
      } else if (transport === 'wifi_lan' || transport === 'android_bridge') {
        const bridge = getAndroidNativeBridge();
        if (!bridge?.printRawBase64) throw new Error('BizBill Pro native printer bridge is unavailable.');
        if (bridge.isPrinterConnected && !bridge.isPrinterConnected()) throw new Error('Printer connection is no longer active. Reconnect it in BizBill Pro.');
        const rawRes = bridge.printRawBase64(uint8ToBase64(bytes));
        const parsed = JSON.parse(rawRes || '{}');
        if (!parsed?.ok) throw new Error(parsed?.error || 'BizBill Pro native bridge rejected the print job.');
      }

      this.updateInfo({
        status: 'connected',
        detailMessage: `Last job transmitted to ${printerName} (${bytes.length} bytes accepted).`,
        lastError: null,
      });

      const confirmationLevel =
        transport === 'wifi_lan' || transport === 'android_bridge'
          ? 'bridge_acknowledged'
          : 'transport_accepted';

      return {
        ok: true,
        bytesSent: bytes.length,
        transport,
        printerName,
        transmittedAt: new Date().toISOString(),
        confirmationLevel,
        message: `Print job transmitted to ${printerName} (${bytes.length} bytes accepted by ${transport.replace(/_/g, ' ')}). Check physical printer output for paper/feed confirmation.`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Thermal print transmission failed.';
      // Check if device actually dropped
      const stillAlive =
        (transport === 'web_bluetooth' && Boolean(this.bleDevice?.gatt?.connected)) ||
        (transport === 'web_usb' && Boolean(this.usbDevice?.opened)) ||
        (transport === 'web_serial' && Boolean(this.serialPort?.writable)) ||
        ((transport === 'wifi_lan' || transport === 'android_bridge') &&
          Boolean(getAndroidNativeBridge()?.isPrinterConnected?.()));

      this.updateInfo({
        status: stillAlive ? 'connected' : 'disconnected',
        transport: stillAlive ? transport : null,
        printerName: stillAlive ? printerName : null,
        detailMessage: msg,
        lastError: msg,
      });

      return {
        ok: false,
        bytesSent: 0,
        transport,
        printerName,
        transmittedAt: new Date().toISOString(),
        confirmationLevel: 'failed',
        message: `Print failed: ${msg}`,
        error: msg,
      };
    } finally {
      this.isSending = false;
    }
  }
}

export const thermalPrinterManager = new ThermalPrinterManager();

