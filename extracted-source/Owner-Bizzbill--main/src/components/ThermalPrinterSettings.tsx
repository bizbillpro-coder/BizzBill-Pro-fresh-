import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bluetooth,
  Cable,
  CheckCircle2,
  Copy,
  ExternalLink,
  Plug,
  Printer,
  RefreshCw,
  Save,
  Smartphone,
  Unplug,
  Usb,
  Wifi,
} from 'lucide-react';
import { useThermalPrinter } from '../context/ThermalPrinterContext';
import {
  buildEscPosLayoutPreviewText,
  getPaperColumnWidth,
} from '../engines/escposBuilder';
import { type NativeAndroidDeviceInfo } from '../engines/hardwarePermissions';
import type {
  Invoice,
  Tenant,
  ThermalCharSize,
  ThermalConnectionType,
  ThermalPaperWidth,
  ThermalPrintDensity,
  ThermalQrMode,
  ThermalFontMode,
  ThermalRasterFontFamily,
} from '../types';

interface ThermalPrinterSettingsProps {
  tenant: Tenant;
  sampleInvoice: Invoice;
}

const TRANSPORT_OPTIONS: {
  id: ThermalConnectionType;
  title: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  {
    id: 'web_bluetooth',
    title: 'Bluetooth (BLE)',
    subtitle: 'BLE GATT 58mm/80mm thermal printers in Chrome/Edge',
    icon: Bluetooth,
  },
  {
    id: 'android_bridge',
    title: 'Android Native Bridge (Bluetooth / USB OTG)',
    subtitle: 'Native Bluetooth SPP, direct USB thermal printers and supported USB-Serial devices',
    icon: Smartphone,
  },
  {
    id: 'web_usb',
    title: 'USB Printer (WebUSB)',
    subtitle: 'Direct USB Bulk-OUT ESC/POS printers (Epson/Xprinter/TVS)',
    icon: Usb,
  },
  {
    id: 'web_serial',
    title: 'USB-Serial / COM (Web Serial)',
    subtitle: 'Virtual COM / RS232 / Desktop BT SPP COM ports',
    icon: Cable,
  },
  {
    id: 'wifi_lan',
    title: 'Wi-Fi / LAN (TCP:9100)',
    subtitle: 'Direct TCP printing from BizBill Pro Android APK',
    icon: Wifi,
  },
];

export const ThermalPrinterSettings: React.FC<ThermalPrinterSettingsProps> = ({
  tenant,
  sampleInvoice,
}) => {
  const {
    info,
    config,
    capabilities,
    androidDevices,
    savingConfig,
    updateConfig,
    saveConfig,
    refreshCapabilities,
    refreshAndroidDevices,
    connect,
    disconnect,
    reconnect,
    printTestReceipt,
  } = useThermalPrinter();

  const [selectedAndroidDevice, setSelectedAndroidDevice] =
    useState<NativeAndroidDeviceInfo | null>(null);
  const [testPrintFeedback, setTestPrintFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const [bleChunkSizeDraft, setBleChunkSizeDraft] = useState(String(config.bleChunkSize));
  const [bleChunkDelayDraft, setBleChunkDelayDraft] = useState(String(config.bleChunkDelayMs));
  const [printerPortDraft, setPrinterPortDraft] = useState(String(config.printerPort));

  useEffect(() => {
    setBleChunkSizeDraft(String(config.bleChunkSize));
    setBleChunkDelayDraft(String(config.bleChunkDelayMs));
    setPrinterPortDraft(String(config.printerPort));
  }, [config.bleChunkSize, config.bleChunkDelayMs, config.printerPort]);

  const commitBoundedInteger = (
    raw: string,
    min: number,
    max: number,
    fallback: number,
    update: (value: number) => void,
    setDraft: (value: string) => void
  ) => {
    const parsed = raw.trim() === '' ? fallback : Number.parseInt(raw, 10);
    const safe = Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
    update(safe);
    setDraft(String(safe));
  };

  const isConnected = info.status === 'connected';
  const isBusy = info.status === 'connecting' || info.status === 'printing';

  const activeFeatureProbe = useMemo(() => {
    if (config.connectionType === 'web_bluetooth') return capabilities.bluetooth;
    if (config.connectionType === 'web_usb') return capabilities.usb;
    if (config.connectionType === 'web_serial') return capabilities.serial;
    return null;
  }, [config.connectionType, capabilities]);

  const anyPolicyBlocked =
    capabilities.serial.state === 'permissions_policy_blocked' ||
    capabilities.usb.state === 'permissions_policy_blocked' ||
    capabilities.bluetooth.state === 'permissions_policy_blocked';

  const cols = getPaperColumnWidth(config.paperWidth, config.characterSize);
  const minimumLineSpacingDots = config.characterSize === 'large' ? 48 : config.characterSize === 'compact' ? 20 : 26;
  const effectiveLineSpacingDots = Math.max(minimumLineSpacingDots, Math.min(80, Math.round(config.lineSpacingDots || 30)));

  const layoutPreview = useMemo(
    () => buildEscPosLayoutPreviewText(sampleInvoice, tenant, config, tenant.receiptConfig),
    [sampleInvoice, tenant, config]
  );

  const handleSave = async () => {
    await saveConfig();
    setSavedNotice('Thermal printer settings saved.');
    setTimeout(() => setSavedNotice(''), 3000);
  };

  const handleConnect = async () => {
    setTestPrintFeedback(null);
    await connect(selectedAndroidDevice);
  };

  const handleTestPrint = async () => {
    setTestPrintFeedback(null);
    const res = await printTestReceipt();
    setTestPrintFeedback({ ok: res.ok, message: res.message });
  };

  const handleCopyStandaloneUrl = async () => {
    try {
      await navigator.clipboard.writeText(capabilities.standaloneUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // ignore clipboard restriction
    }
  };

  return (
    <div className="space-y-5 text-xs">
      {savedNotice && (
        <div className="rounded-lg bg-emerald-600 text-white px-4 py-2 font-medium">
          {savedNotice}
        </div>
      )}

      {/* Embedded Preview Permissions-Policy Banner */}
      {(capabilities.inEmbeddedIframe || anyPolicyBlocked) && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-2.5">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1 flex-1 min-w-0">
              <div className="font-bold text-amber-900 dark:text-amber-200 text-xs">
                Embedded Preview Hardware Policy Notice (Not a User Permission Denial)
              </div>
              <p className="text-amber-800 dark:text-amber-300 leading-relaxed">
                This app is currently running inside an embedded preview frame (iframe) whose{' '}
                <strong>Permissions Policy</strong> restricts direct browser access to{' '}
                <code className="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50">serial</code>,{' '}
                <code className="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50">usb</code>, and/or{' '}
                <code className="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50">bluetooth</code>.
                BizBill Pro detects this upfront and will never repeatedly trigger blocked port dialogs.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {capabilities.standaloneUrl && (
                  <a
                    href={capabilities.standaloneUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-amber-600 text-white font-semibold hover:opacity-90"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open in Standalone Browser Tab
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyStandaloneUrl()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-400 dark:border-amber-700 bg-white dark:bg-slate-900 text-amber-900 dark:text-amber-200 font-medium"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copiedUrl ? 'URL Copied' : 'Copy App URL'}
                </button>
                <span className="text-[11px] text-amber-800 dark:text-amber-300">
                  Use the BizBill Pro native printer connection for direct Bluetooth, USB/OTG and Wi-Fi printing.
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 1. REAL LIVE CONNECTION STATUS CARD */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isConnected
                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400'
                  : info.status === 'error'
                  ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Printer className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  Physical Thermal Receipt Printer
                </h4>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                    isConnected
                      ? 'bg-emerald-600 text-white'
                      : info.status === 'connecting' || info.status === 'printing'
                      ? 'bg-blue-600 text-white'
                      : info.status === 'error'
                      ? 'bg-rose-600 text-white'
                      : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {info.status === 'connected'
                    ? 'Connected'
                    : info.status === 'connecting'
                    ? 'Connecting...'
                    : info.status === 'printing'
                    ? 'Printing...'
                    : info.status === 'error'
                    ? 'Error / Disconnected'
                    : 'Disconnected'}
                </span>
              </div>
              <div className="text-slate-700 dark:text-slate-300 font-medium">
                {isConnected && info.printerName ? (
                  <>
                    Active Printer: <strong className="font-mono">{info.printerName}</strong>
                    {info.printerAddress && (
                      <span className="text-slate-500"> · {info.printerAddress}</span>
                    )}
                  </>
                ) : (
                  'No physical thermal printer connected.'
                )}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {info.detailMessage}
              </div>
            </div>
          </div>

          {/* Primary Hardware Actions */}
          <div className="flex flex-wrap items-center gap-2">
            {!isConnected ? (
              <button
                type="button"
                disabled={isBusy || (activeFeatureProbe !== null && !activeFeatureProbe.usable)}
                onClick={() => void handleConnect()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-45 transition"
              >
                <Plug className="w-3.5 h-3.5" />
                {info.status === 'connecting' ? 'Connecting...' : 'Connect Printer'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleTestPrint()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  <Printer className="w-3.5 h-3.5" />
                  {info.status === 'printing' ? 'Sending...' : 'Test Print'}
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void disconnect()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/30"
                >
                  <Unplug className="w-3.5 h-3.5" />
                  Disconnect Printer
                </button>
              </>
            )}

            {!isConnected && config.lastPrinterName && (
              <button
                type="button"
                disabled={isBusy || (activeFeatureProbe !== null && !activeFeatureProbe.usable)}
                onClick={() => void reconnect()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45"
                title={`Reconnect to ${config.lastPrinterName}`}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reconnect
              </button>
            )}
          </div>
        </div>

        {/* Genuine Error / Alternative Box */}
        {info.lastError && (
          <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 space-y-1">
            <div className="font-semibold text-rose-800 dark:text-rose-300">{info.lastError}</div>
            {info.recommendedAlternative && (
              <div className="text-[11px] text-rose-700 dark:text-rose-400">
                <strong>Recommended alternative:</strong> {info.recommendedAlternative}
              </div>
            )}
          </div>
        )}

        {/* Real Test Print Transmission Result */}
        {testPrintFeedback && (
          <div
            className={`rounded-lg border p-3 flex items-start gap-2 ${
              testPrintFeedback.ok
                ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300'
            }`}
          >
            {testPrintFeedback.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{testPrintFeedback.message}</span>
          </div>
        )}

        {/* Live Hardware Capability Matrix */}
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center justify-between mb-2">
            <span className="font-semibold text-slate-700 dark:text-slate-300">
              Live Browser & Device Hardware Capability Check
            </span>
            <button
              type="button"
              onClick={refreshCapabilities}
              className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <RefreshCw className="w-3 h-3" /> Re-check
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
            {(
              [
                ['Web Bluetooth (BLE)', capabilities.bluetooth.state],
                ['WebUSB (Direct USB)', capabilities.usb.state],
                ['Web Serial (COM)', capabilities.serial.state],
                [
                  'Android Kotlin Bridge',
                  capabilities.hasAndroidNativeBridge ? 'available' : 'bridge_required',
                ],
                ['Wi-Fi / LAN TCP', capabilities.hasAndroidNativeBridge ? 'available' : 'bridge_required'],
              ] as [string, string][]
            ).map(([label, st]) => (
              <div
                key={label}
                className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-2.5 py-2"
              >
                <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                  {label}
                </div>
                <div
                  className={`text-[10px] font-semibold mt-0.5 ${
                    st === 'available'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : st === 'permissions_policy_blocked'
                      ? 'text-amber-600 dark:text-amber-400'
                      : st === 'bridge_required'
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-slate-500'
                  }`}
                >
                  {st === 'available'
                    ? 'Supported & Permitted'
                    : st === 'permissions_policy_blocked'
                    ? 'Blocked by Preview Policy'
                    : st === 'insecure_context'
                    ? 'Requires HTTPS'
                    : st === 'bridge_required'
                    ? 'Requires Local / Native Bridge'
                    : 'Not Supported on Browser'}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 2. CONNECTION METHOD + SETTINGS + LIVE 58mm/80mm COLUMN PREVIEW */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-7 space-y-4">
          {/* Connection Transport Selector */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <h4 className="text-sm font-bold text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
              1. Connection Transport & Printer Discovery
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {TRANSPORT_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = config.connectionType === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateConfig({ connectionType: opt.id })}
                    className={`text-left p-3 rounded-xl border transition ${
                      active
                        ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/40'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                      <Icon
                        className={`w-4 h-4 ${
                          active ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'
                        }`}
                      />
                      <span>{opt.title}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
                      {opt.subtitle}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Active browser API warning if chosen transport is unavailable / policy-blocked */}
            {activeFeatureProbe && !activeFeatureProbe.usable && (
              <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-1">
                <div className="font-semibold text-amber-900 dark:text-amber-200">
                  {activeFeatureProbe.reason}
                </div>
                <div className="text-[11px] text-amber-800 dark:text-amber-300">
                  {activeFeatureProbe.recommendedAlternative}
                </div>
              </div>
            )}

            {/* Transport-Specific Configuration */}
            {config.connectionType === 'web_bluetooth' && (
              <div className="space-y-3 pt-1">
                <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  <strong>Important about Bluetooth Thermal Printers:</strong> Web Bluetooth only
                  communicates with <strong>Bluetooth Low Energy (BLE)</strong> printers. Most low-cost
                  58mm/80mm Indian POS printers (RPP02N, MPT-II, Everycom, Shreyans, Rugtek) use{' '}
                  <strong>Bluetooth Classic (SPP)</strong>. If your printer does not appear in the BLE
                  picker, switch to <strong>Android Bluetooth Classic (SPP)</strong> above.
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1 font-medium">
                    BLE Chunk Size (bytes)
                    <input
                      type="number"
                      min={20}
                      max={512}
                      value={bleChunkSizeDraft}
                      onChange={(e) => setBleChunkSizeDraft(e.target.value)}
                      onBlur={() => commitBoundedInteger(bleChunkSizeDraft, 20, 512, 100, (value) => updateConfig({ bleChunkSize: value }), setBleChunkSizeDraft)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1 font-medium">
                    BLE Chunk Delay (ms)
                    <input
                      type="number"
                      min={5}
                      max={150}
                      value={bleChunkDelayDraft}
                      onChange={(e) => setBleChunkDelayDraft(e.target.value)}
                      onBlur={() => commitBoundedInteger(bleChunkDelayDraft, 5, 150, 25, (value) => updateConfig({ bleChunkDelayMs: value }), setBleChunkDelayDraft)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                    />
                  </label>
                </div>
              </div>
            )}

            {config.connectionType === 'web_usb' && (
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                <strong>Direct USB (WebUSB):</strong> Works in standalone Chrome/Edge on Desktop &
                Android (via USB-OTG) for ESC/POS USB Printer Class 7 devices (Epson, Star, TVS,
                Xprinter, Rugtek). On Windows, if the OS printer spooler locks the USB interface,
                either switch the device driver to WinUSB (Zadig) or use{' '}
                <strong>USB-Serial / COM</strong> or the BizBill Pro Android APK's native Wi-Fi/LAN TCP connection.
              </div>
            )}

            {config.connectionType === 'web_serial' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <label className="flex flex-col gap-1 font-medium">
                  Serial Baud Rate
                  <select
                    value={config.baudRate}
                    onChange={(e) => updateConfig({ baudRate: parseInt(e.target.value, 10) })}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                  >
                    {[9600, 19200, 38400, 57600, 115200].map((b) => (
                      <option key={b} value={b}>
                        {b} bps
                      </option>
                    ))}
                  </select>
                </label>
                <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-2.5 text-[11px] text-slate-600 dark:text-slate-300">
                  Works on Desktop Chrome/Edge for USB-to-Serial thermal printers and Windows/macOS
                  paired Bluetooth SPP virtual COM ports.
                </div>
              </div>
            )}

            {config.connectionType === 'wifi_lan' && (
              <div className="space-y-3 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="flex flex-col gap-1 font-medium">
                    Printer Local IP (RFC1918)
                    <input
                      value={config.printerIp}
                      onChange={(e) => updateConfig({ printerIp: e.target.value })}
                      placeholder="192.168.1.100"
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1 font-medium">
                    ESC/POS TCP Port
                    <input
                      type="number"
                      value={printerPortDraft}
                      onChange={(e) => setPrinterPortDraft(e.target.value)}
                      onBlur={() => commitBoundedInteger(printerPortDraft, 1, 65535, 9100, (value) => updateConfig({ printerPort: value }), setPrinterPortDraft)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                    />
                  </label>

                </div>


              </div>
            )}

            {config.connectionType === 'android_bridge' && (
              <div className="space-y-3 pt-1">
                <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 flex items-center justify-between gap-3">
                  <div className="text-[11px] text-slate-600 dark:text-slate-300">
                    BizBill Pro uses its built-in Android hardware bridge. No external print-service or companion app is required.
                  </div>
                  <button type="button" onClick={() => refreshAndroidDevices()}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap">
                    <RefreshCw className="w-3.5 h-3.5" /> Refresh Devices
                  </button>
                </div>

                <div className="space-y-2">
                    {!capabilities.hasAndroidNativeBridge ? (
                      <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 text-[11px] text-slate-600 dark:text-slate-300">
                        <strong>Native Kotlin Bridge not detected in this browser.</strong> Load
                        BizBill Pro inside the Kotlin Android WebView host app (
                        <code>android-bridge/MainActivity.kt</code> +{' '}
                        <code>BizBillHardwareBridge.kt</code>) to automatically scan paired Bluetooth SPP,
                        USB Printer-Class/vendor-bulk devices, and supported USB-Serial chipsets while the
                        app is open. Android may ask once for USB access — tap Allow; BizBill Pro retries
                        automatically.
                      </div>
                    ) : androidDevices.length === 0 ? (
                      <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 text-[11px] text-slate-600 dark:text-slate-300">
                        No paired Bluetooth Classic or USB-Serial printers returned yet. Pair your
                        58mm/80mm printer in Android Bluetooth Settings and click Refresh.
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
                        {androidDevices.map((dev) => (
                          <div
                            key={`${dev.transport}_${dev.address}`}
                            className={`flex items-center justify-between gap-2 px-3 py-2 ${
                              selectedAndroidDevice?.address === dev.address
                                ? 'bg-emerald-50 dark:bg-emerald-950/40'
                                : 'bg-white dark:bg-slate-900'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 dark:text-white truncate">
                                {dev.name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500">
                                {dev.transport === 'bluetooth_spp'
                                  ? 'Bluetooth Classic SPP'
                                  : dev.transport === 'usb_printer'
                                  ? 'Direct USB Printer (Printer Class)'
                                  : 'USB-Serial'}{' '}
                                · {dev.address}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedAndroidDevice(dev);
                                void connect(dev);
                              }}
                              className="px-3 py-1 rounded-md bg-emerald-600 text-white font-semibold hover:bg-emerald-700 shrink-0"
                            >
                              Connect
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                </div>
              </div>
            )}
          </div>

          {/* Paper Width, Density, Character Size & Hardware Options */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
            <h4 className="text-sm font-bold text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
              2. ESC/POS Paper Width, Print Density & Hardware Controls
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Paper Width</span>
                <div className="grid grid-cols-2 gap-2">
                  {(['58mm', '80mm'] as ThermalPaperWidth[]).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => updateConfig({ paperWidth: w })}
                      className={`py-2 px-3 rounded-lg border font-bold transition ${
                        config.paperWidth === w
                          ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {w} ({w === '58mm' ? '32/42 cols' : '48/64 cols'})
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex flex-col gap-1 font-medium">
                Print Density (Darkness)
                <select
                  value={config.printDensity}
                  onChange={(e) =>
                    updateConfig({ printDensity: e.target.value as ThermalPrintDensity })
                  }
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="light">Light (Saves thermal head / battery)</option>
                  <option value="normal">Normal (Standard crisp receipt)</option>
                  <option value="dark">Dark (High-contrast retail paper)</option>
                  <option value="extra_dark">Extra Dark (Low-sensitivity paper rolls)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Physical Receipt Font Mode
                <select
                  value={config.printFontMode || 'native_escpos'}
                  onChange={(e) => updateConfig({ printFontMode: e.target.value as ThermalFontMode })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="native_escpos">Native ESC/POS Fonts (fastest)</option>
                  <option value="raster_font">Raster Font — choose font family</option>
                  <option value="raster_monospace">Fully Monospace Raster (consistent)</option>
                </select>
              </label>

              {config.printFontMode === 'raster_font' && (
                <label className="flex flex-col gap-1 font-medium">
                  Raster Font Family
                  <select
                    value={config.rasterFontFamily || 'DejaVu Sans Mono'}
                    onChange={(e) => updateConfig({ rasterFontFamily: e.target.value as ThermalRasterFontFamily })}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  >
                    <option value="DejaVu Sans Mono">DejaVu Sans Mono</option>
                    <option value="Liberation Mono">Liberation Mono</option>
                    <option value="Courier New">Courier New</option>
                    <option value="Arial">Arial</option>
                  </select>
                </label>
              )}

              <div className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                <strong>Native ESC/POS</strong> uses the printer's built-in font and is usually fastest.
                <strong> Raster Font</strong> prints using the selected app font. <strong>Fully Monospace Raster</strong>
                converts every receipt text line to bitmap dots for a consistent fixed-width appearance.
                Raster modes can take longer and send more data. Font availability depends on the Android WebView;
                unavailable families fall back to a generic font.
              </div>

              <label className="flex flex-col gap-1 font-medium">
                Character Size (ESC/POS Font)
                <select
                  value={config.characterSize}
                  onChange={(e) =>
                    updateConfig({ characterSize: e.target.value as ThermalCharSize })
                  }
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="compact">
                    Compact — Font B ({config.paperWidth === '58mm' ? '42' : '64'} chars/line)
                  </option>
                  <option value="normal">
                    Normal — Font A ({config.paperWidth === '58mm' ? '32' : '48'} chars/line)
                  </option>
                  <option value="large">
                    Large — Double Height ({config.paperWidth === '58mm' ? '32' : '48'} chars/line)
                  </option>
                </select>
              </label>

              <label className="flex flex-col gap-1 font-medium">
                UPI QR Code Encoding Mode
                <select
                  value={config.qrMode}
                  onChange={(e) => updateConfig({ qrMode: e.target.value as ThermalQrMode })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="native_escpos">Native ESC/POS QR (GS ( k — Fastest)</option>
                  <option value="raster_bitmap">
                    Raster Bitmap QR (GS v 0 — Best for older 58mm printers)
                  </option>
                </select>
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Feed Lines After Receipt: {config.feedLinesAfter} lines
                <input
                  type="range"
                  min={1}
                  max={10}
                  value={config.feedLinesAfter}
                  onChange={(e) =>
                    updateConfig({ feedLinesAfter: parseInt(e.target.value, 10) || 4 })
                  }
                />
              </label>
              {(config.printFontMode === 'raster_font' || config.printFontMode === 'raster_monospace') && (
                <label className="flex flex-col gap-1 font-medium sm:col-span-2">
                  Raster Line Height: {(config.rasterLineHeight ?? 1.25).toFixed(2)}×
                  <input
                    type="range"
                    min={1}
                    max={1.8}
                    step={0.05}
                    value={config.rasterLineHeight ?? 1.25}
                    onChange={(e) => updateConfig({ rasterLineHeight: Math.max(1, Math.min(1.8, parseFloat(e.target.value) || 1)) })}
                  />
                  <span className="text-[10px] text-slate-500">
                    1.00 = tightest glyph-safe spacing · 1.15 = balanced · 1.80 = more spacing.
                    A small vertical safety margin prevents clipping at the top of letters.
                  </span>
                </label>
              )}

              {config.printFontMode === 'native_escpos' && (
                <label className="flex flex-col gap-1 font-medium">
                  Printed Line Spacing: {effectiveLineSpacingDots} dots
                  <input
                    type="range"
                    min={minimumLineSpacingDots}
                    max={80}
                    value={effectiveLineSpacingDots}
                    onChange={(e) => updateConfig({ lineSpacingDots: parseInt(e.target.value, 10) || 30 })}
                  />
                  <span className="text-[10px] text-slate-500">The safe minimum adjusts to the selected printer font height to prevent the tops of letters being clipped.</span>
                </label>
              )}

              <div className="flex flex-col justify-center gap-2 pt-1">
                <label className="flex flex-col gap-1 font-medium">
                  Paper cutter mode
                  <select
                    value={!config.autoCut || config.cutMode === 'none' ? 'none' : config.cutMode}
                    onChange={(e) => {
                      const mode = e.target.value as 'full' | 'partial' | 'none';
                      updateConfig({ autoCut: mode !== 'none', cutMode: mode });
                    }}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  >
                    <option value="partial">Partial cut</option>
                    <option value="full">Full cut</option>
                    <option value="none">No automatic cut (tear manually)</option>
                  </select>
                </label>
                <p className="text-[10px] text-slate-500 dark:text-slate-400">
                  Use only if your printer has a compatible cutter. Some models ignore full-cut commands.
                </p>
                <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
                  <input
                    type="checkbox"
                    checked={config.boldItemDetails !== false}
                    onChange={(e) => updateConfig({ boldItemDetails: e.target.checked })}
                    className="rounded text-emerald-600"
                  />
                  Print item details in bold (serial numbers always bold)
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
                  <input
                    type="checkbox"
                    checked={config.printLogoRaster}
                    onChange={(e) => updateConfig({ printLogoRaster: e.target.checked })}
                    className="rounded text-emerald-600"
                  />
                  Print Monochrome Shop Logo Bitmap (GS v 0)
                </label>
              </div>
            </div>

            <button
              type="button"
              disabled={savingConfig}
              onClick={() => void handleSave()}
              className="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {savingConfig ? 'Saving...' : 'Save Thermal Printer Settings'}
            </button>
          </div>

          {/* Native Android Printing Guide */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
            <h4 className="text-sm font-bold text-slate-900 dark:text-white">BizBill Pro Direct Thermal Printing</h4>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              In the BizBill Pro Android APK, pair Bluetooth printers once in Android Bluetooth settings, or connect a supported USB/OTG printer. For Wi-Fi, enter the printer's local IP address and raw ESC/POS TCP port (commonly 9100). BizBill Pro opens the hardware connection itself; no third-party print-service or companion app is used.
            </p>
          </div>
        </div>

        {/* Right Column: Exact 58mm / 80mm ESC/POS Column-Wrap Output Preview */}
        <div className="xl:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900/70 p-4 space-y-3 sticky top-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-bold text-slate-900 dark:text-white">
                ESC/POS {config.paperWidth} Character-Grid Preview
              </div>
              <div className="text-[11px] text-slate-500">
                Exact {cols} chars/line · Zero text clipping or overlapping
              </div>
            </div>
            <span className="px-2 py-0.5 rounded bg-slate-900 dark:bg-emerald-600 text-white font-mono text-[11px] font-bold">
              {config.paperWidth} · {cols}ch
            </span>
          </div>

          <div className="overflow-x-auto flex justify-center">
            <pre
              className="bg-white text-slate-900 border border-slate-300 rounded-md p-3.5 shadow-sm font-mono text-[11px] leading-[1.35] whitespace-pre"
              style={{ width: 'fit-content' }}
            >
              {layoutPreview}
            </pre>
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            Note: Shop logo bitmap, bold emphasis, double-height grand total, UPI QR code, paper
            feed, and auto-cut commands are encoded directly into the binary ESC/POS stream sent to
            the connected printer.
          </p>
        </div>
      </div>
    </div>
  );
};
