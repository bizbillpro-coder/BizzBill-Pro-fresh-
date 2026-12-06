/**
 * Real Browser Hardware API & Permissions-Policy Detector.
 *
 * Prevents repeated calls to navigator.serial.requestPort() / navigator.usb.requestDevice() /
 * navigator.bluetooth.requestDevice() when an embedded iframe (such as Google AI Studio Preview)
 * blocks hardware access via Permissions-Policy headers/iframe attributes.
 *
 * Strictly distinguishes:
 *  - permissions_policy_blocked (iframe/host policy block — NOT a user permission denial)
 *  - unsupported_browser        (browser/OS does not expose the API)
 *  - insecure_context           (requires HTTPS or localhost)
 *  - user_cancelled             (user closed device picker)
 *  - available                  (genuinely supported & permitted)
 */

export type BrowserHardwareFeature = 'serial' | 'usb' | 'bluetooth';

export type FeatureSupportState =
  | 'available'
  | 'permissions_policy_blocked'
  | 'unsupported_browser'
  | 'insecure_context';

export interface FeatureProbeResult {
  feature: BrowserHardwareFeature;
  state: FeatureSupportState;
  usable: boolean;
  inEmbeddedIframe: boolean;
  isAndroid: boolean;
  reason: string;
  recommendedAlternative: string;
}

export interface ClassifiedHardwareError {
  kind:
    | 'permissions_policy_blocked'
    | 'user_cancelled'
    | 'user_denied_or_os_locked'
    | 'unsupported'
    | 'transport_error';
  message: string;
  recommendedAlternative?: string;
}

export interface NativeAndroidDeviceInfo {
  id: string;
  name: string;
  address: string;
  transport: 'bluetooth_spp' | 'usb_serial' | 'usb_printer';
  vendorId?: number;
  productId?: number;
  paired?: boolean;
}

/**
 * Contract exposed by our Kotlin Android WebView bridge (`BizBillHardwareBridge.kt`)
 * on `window.BizBillAndroidHardware`.
 */
export interface BizBillAndroidHardwareBridge {
  getVersion?: () => string;
  listBluetoothPrinters?: () => string; // JSON string of NativeAndroidDeviceInfo[]
  listUsbSerialDevices?: () => string; // JSON string of USB-Serial NativeAndroidDeviceInfo[]
  listUsbPrinterDevices?: () => string; // JSON string of standard USB Printer Class devices
  connectPrinter?: (transport: string, addressOrDeviceId: string, baudRate: number) => string; // JSON { ok, name, address, error? }
  connectNetworkPrinter?: (host: string, port: number) => string; // JSON { ok, name, address, error? }
  disconnectPrinter?: () => string; // JSON { ok }
  isPrinterConnected?: () => boolean;
  getConnectedPrinterName?: () => string;
  printRawBase64?: (base64EscPos: string) => string; // JSON { ok, bytesWritten?, error? }
  printPdfBase64?: (base64Pdf: string, jobName: string, paperSize: 'A4' | 'A5') => string; // JSON { ok, queued?, pageCount?, error? }
  savePdfBase64?: (base64Pdf: string, fileName: string) => string; // JSON { ok, fileName?, uri?, location?, error? }
  connectScale?: (transport: string, addressOrDeviceId: string, baudRate: number, protocol: string) => string;
  disconnectScale?: () => string;
  isScaleConnected?: () => boolean;
  sendScaleCommand?: (command: string) => string;
}

const FEATURE_LABELS: Record<BrowserHardwareFeature, string> = {
  serial: 'Web Serial (USB/RS232)',
  usb: 'WebUSB (Direct USB)',
  bluetooth: 'Web Bluetooth (BLE)',
};

// Runtime cache so once Permissions Policy blocks a feature in this frame,
// we NEVER repeatedly invoke requestPort() / requestDevice() again.
const policyBlockedRuntimeCache = new Set<BrowserHardwareFeature>();

export function markFeaturePolicyBlocked(feature: BrowserHardwareFeature): void {
  policyBlockedRuntimeCache.add(feature);
}

export function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent || '');
}

export function getAndroidNativeBridge(): BizBillAndroidHardwareBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    BizBillAndroidHardware?: BizBillAndroidHardwareBridge;
    BizBillAndroidPrinter?: BizBillAndroidHardwareBridge;
  };
  return w.BizBillAndroidHardware || w.BizBillAndroidPrinter || null;
}

export function hasAndroidNativeHardwareBridge(): boolean {
  return getAndroidNativeBridge() !== null;
}

export function getStandaloneAppUrl(): string {
  if (typeof window === 'undefined') return '';
  return window.location.href;
}

function checkDocumentPermissionsPolicy(feature: BrowserHardwareFeature): boolean | null {
  if (typeof document === 'undefined') return null;
  const doc = document as unknown as {
    permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
    featurePolicy?: { allowsFeature?: (name: string) => boolean };
  };
  try {
    if (doc.permissionsPolicy && typeof doc.permissionsPolicy.allowsFeature === 'function') {
      return doc.permissionsPolicy.allowsFeature(feature);
    }
    if (doc.featurePolicy && typeof doc.featurePolicy.allowsFeature === 'function') {
      return doc.featurePolicy.allowsFeature(feature);
    }
  } catch {
    // Some browsers throw for unrecognized policy token names
  }
  return null;
}

/**
 * Probes whether a browser hardware API (`serial`, `usb`, or `bluetooth`)
 * is BOTH implemented by this browser AND permitted by Permissions Policy.
 */
export function probeBrowserHardwareFeature(feature: BrowserHardwareFeature): FeatureProbeResult {
  const inEmbeddedIframe = isEmbeddedIframe();
  const isAndroid = isAndroidDevice();
  const label = FEATURE_LABELS[feature];

  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      feature,
      state: 'unsupported_browser',
      usable: false,
      inEmbeddedIframe: false,
      isAndroid: false,
      reason: `${label} is only available in a browser runtime.`,
      recommendedAlternative: 'Use a supported desktop Chromium browser or the Android Native Bridge.',
    };
  }

  if (!window.isSecureContext) {
    return {
      feature,
      state: 'insecure_context',
      usable: false,
      inEmbeddedIframe,
      isAndroid,
      reason: `${label} requires a secure HTTPS or localhost origin.`,
      recommendedAlternative: 'Open BizBill Pro over HTTPS (or localhost) to connect hardware devices.',
    };
  }

  const apiExists =
    (feature === 'serial' && 'serial' in navigator) ||
    (feature === 'usb' && 'usb' in navigator) ||
    (feature === 'bluetooth' && 'bluetooth' in navigator);

  if (!apiExists) {
    if (feature === 'serial' && isAndroid) {
      return {
        feature,
        state: 'unsupported_browser',
        usable: false,
        inEmbeddedIframe,
        isAndroid,
        reason:
          'Chrome on Android does not implement the Web Serial API for USB-Serial / RS232 adapters.',
        recommendedAlternative:
          'Use the Android Native Hardware Bridge (Kotlin USB-Serial / Bluetooth Classic SPP) on Android.',
      };
    }
    return {
      feature,
      state: 'unsupported_browser',
      usable: false,
      inEmbeddedIframe,
      isAndroid,
      reason: `${label} is not supported by this browser.`,
      recommendedAlternative:
        feature === 'bluetooth'
          ? 'Use Chrome/Edge on Android or Desktop for BLE printers, or use the Android Native Bridge for Bluetooth Classic (SPP) printers.'
          : 'Open BizBill Pro in standalone Chrome or Edge on desktop, or use the BizBill Pro native Android APK for direct printer access.',
    };
  }

  if (policyBlockedRuntimeCache.has(feature)) {
    return {
      feature,
      state: 'permissions_policy_blocked',
      usable: false,
      inEmbeddedIframe,
      isAndroid,
      reason: inEmbeddedIframe
        ? `Embedded Preview (iframe) blocks ${label} access via Permissions Policy. This is NOT a user permission denial.`
        : `${label} is blocked by this page's Permissions Policy header.`,
      recommendedAlternative: isAndroid
        ? 'Open the app URL in standalone Chrome or wrap it with the Android Native Kotlin Bridge.'
        : 'Open the app URL directly in a standalone Chrome/Edge tab (outside embedded Preview), or use the BizBill Pro Android APK for native Wi-Fi/LAN TCP printing.',
    };
  }

  const policyAllowed = checkDocumentPermissionsPolicy(feature);
  if (policyAllowed === false) {
    policyBlockedRuntimeCache.add(feature);
    return {
      feature,
      state: 'permissions_policy_blocked',
      usable: false,
      inEmbeddedIframe,
      isAndroid,
      reason: inEmbeddedIframe
        ? `Embedded Preview (iframe) disallows '${feature}' via Permissions Policy. This is a host iframe restriction, not a user denial.`
        : `Browser Permissions Policy disallows '${feature}' on this origin.`,
      recommendedAlternative: isAndroid
        ? 'Open BizBill Pro in standalone Chrome (for BLE/WebUSB) or use the Android Native Kotlin Bridge for Bluetooth Classic SPP / USB Serial.'
        : 'Open BizBill Pro directly in a standalone Chrome or Edge browser tab (outside embedded Preview).',
    };
  }

  return {
    feature,
    state: 'available',
    usable: true,
    inEmbeddedIframe,
    isAndroid,
    reason: `${label} is supported and permitted in this browser context.`,
    recommendedAlternative: '',
  };
}

/**
 * Classifies errors thrown by requestPort() / requestDevice() / open() without
 * conflating Permissions-Policy blocks with user permission denials.
 */
export function classifyHardwareError(
  feature: BrowserHardwareFeature,
  err: unknown
): ClassifiedHardwareError {
  const label = FEATURE_LABELS[feature];
  const rawName = err instanceof Error ? err.name : '';
  const rawMsg = err instanceof Error ? err.message : String(err || '');
  const lower = `${rawName} ${rawMsg}`.toLowerCase();

  // 1. Permissions-Policy / Feature-Policy block (e.g. Google AI Studio Preview iframe)
  if (
    lower.includes('permissions policy') ||
    lower.includes('feature policy') ||
    lower.includes('disallowed by permissions') ||
    (rawName === 'SecurityError' && isEmbeddedIframe())
  ) {
    markFeaturePolicyBlocked(feature);
    return {
      kind: 'permissions_policy_blocked',
      message: isEmbeddedIframe()
        ? `Embedded Preview blocks ${label} access via iframe Permissions Policy. This is NOT a user permission denial — hardware calls are now paused in this embedded frame.`
        : `${label} is blocked by Permissions Policy on this page.`,
      recommendedAlternative: isAndroidDevice()
        ? 'Open BizBill Pro in standalone Android Chrome or connect via the Android Native Kotlin Hardware Bridge.'
        : 'Open BizBill Pro directly in a standalone Chrome/Edge browser tab (outside Google AI Studio Preview), or use the BizBill Pro Android APK for native Wi-Fi/LAN TCP printing.',
    };
  }

  // 2. User closed device picker without selecting a device
  if (
    rawName === 'NotFoundError' ||
    rawName === 'AbortError' ||
    lower.includes('no port selected') ||
    lower.includes('no device selected') ||
    lower.includes('user cancelled') ||
    lower.includes('user canceled')
  ) {
    return {
      kind: 'user_cancelled',
      message: `No ${label} device selected (picker closed).`,
    };
  }

  // 3. OS driver lock / busy port / genuine permission denial
  if (rawName === 'NotAllowedError' || rawName === 'SecurityError' || lower.includes('access denied')) {
    const usbHint =
      feature === 'usb'
        ? ' On Windows, WebUSB requires the WinUSB driver (via Zadig) if the OS printer spooler holds the USB interface. Otherwise use Web Serial or Wi-Fi/LAN.'
        : '';
    return {
      kind: 'user_denied_or_os_locked',
      message: `${label} access failed (${rawMsg || rawName}).${usbHint}`,
      recommendedAlternative:
        feature === 'usb'
          ? 'Try Web Serial (if printer exposes a virtual COM port) or Wi-Fi/LAN Print Bridge.'
          : undefined,
    };
  }

  // 4. Device disconnected / network / GATT error
  return {
    kind: 'transport_error',
    message: rawMsg || `${label} communication error.`,
  };
}
