import {
  classifyHardwareError,
  getAndroidNativeBridge,
  probeBrowserHardwareFeature,
} from './hardwarePermissions';
import type { ScaleConfig, ScaleProtocol } from '../types';

export type ScaleConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error'
  | 'unsupported'
  | 'policy_blocked';

export interface ScaleReading {
  weight: number;
  unit: 'kg' | 'g';
  stable: boolean;
  rawFrame: string;
  timestamp: number;
  isSimulated: boolean;
}

export interface ScaleAdapterCallbacks {
  onReading: (reading: ScaleReading) => void;
  onStatusChange: (status: ScaleConnectionStatus, message: string) => void;
}

export interface WeighingScaleAdapter {
  readonly id: string;
  readonly label: string;
  readonly isSimulated: boolean;
  isSupported(): boolean;
  connect(config: ScaleConfig, callbacks: ScaleAdapterCallbacks): Promise<void>;
  disconnect(): Promise<void>;
  zero(): Promise<void>;
  tare(): Promise<void>;
}

/**
 * Parses a raw ASCII serial frame from common retail electronic weighing scales.
 * Supports Generic ASCII, Essae, CAS, Mettler-Toledo, and A&D frames.
 */
export function parseScaleProtocolFrame(
  rawLine: string,
  protocol: ScaleProtocol,
  defaultUnit: 'kg' | 'g' = 'kg'
): Omit<ScaleReading, 'timestamp' | 'isSimulated'> | null {
  const cleaned = rawLine.replace(/[\x02\x03\r\n]/g, '').trim();
  if (!cleaned) return null;

  // Detect stability markers used across CAS/Essae/A&D/Mettler protocols
  const unstableFlag =
    /\b(US|UNSTABLE|D|M)\b/i.test(cleaned) || cleaned.startsWith('US,') || cleaned.startsWith('U');
  const stableFlag =
    !unstableFlag &&
    (/\b(ST|GS|NT|S|OK)\b/i.test(cleaned) || !/[a-z]/i.test(cleaned.replace(/(kg|g|lb)/gi, '')));

  // Extract signed numeric reading
  const numMatch = cleaned.match(/([+-]?\s*\d+(?:\.\d+)?)/);
  if (!numMatch) return null;

  const numericValue = parseFloat(numMatch[1].replace(/\s+/g, ''));
  if (!Number.isFinite(numericValue)) return null;

  // Determine unit from frame or protocol fallback
  let unit: 'kg' | 'g' = defaultUnit;
  if (/\bkg\b/i.test(cleaned) || cleaned.toLowerCase().endsWith('kg')) {
    unit = 'kg';
  } else if (/\bg\b/i.test(cleaned) || (cleaned.toLowerCase().endsWith('g') && !cleaned.toLowerCase().endsWith('kg'))) {
    unit = 'g';
  } else if (protocol === 'essae' || protocol === 'cas' || protocol === 'mettler_toledo') {
    unit = defaultUnit;
  }

  // Reject negative weight readings as invalid for billing (unless tared near zero)
  if (numericValue < -0.001) {
    return null;
  }

  return {
    weight: Math.max(0, Number(numericValue.toFixed(3))),
    unit,
    stable: stableFlag,
    rawFrame: cleaned,
  };
}

/**
 * Adapter 1: Real Web Serial API (USB / RS232 Serial Scales)
 * Performs pre-flight Permissions-Policy detection so requestPort() is NEVER called
 * repeatedly when an embedded preview iframe disallows 'serial'.
 */
export class WebSerialScaleAdapter implements WeighingScaleAdapter {
  readonly id = 'serial_usb';
  readonly label = 'USB / RS232 Serial Scale (Web Serial API)';
  readonly isSimulated = false;

  private port: any = null;
  private reader: ReadableStreamDefaultReader<string> | null = null;
  private keepReading = false;
  private callbacks: ScaleAdapterCallbacks | null = null;

  isSupported(): boolean {
    return probeBrowserHardwareFeature('serial').usable;
  }

  async connect(config: ScaleConfig, callbacks: ScaleAdapterCallbacks): Promise<void> {
    this.callbacks = callbacks;
    const probe = probeBrowserHardwareFeature('serial');
    if (!probe.usable) {
      const nextStatus: ScaleConnectionStatus =
        probe.state === 'permissions_policy_blocked' ? 'policy_blocked' : 'unsupported';
      callbacks.onStatusChange(
        nextStatus,
        `${probe.reason}${probe.recommendedAlternative ? ` ${probe.recommendedAlternative}` : ''}`
      );
      return;
    }

    try {
      callbacks.onStatusChange('connecting', 'Waiting for USB/RS232 serial port selection...');
      const serial = (navigator as any).serial;
      this.port = await serial.requestPort();
      await this.port.open({
        baudRate: config.baudRate || 9600,
        dataBits: config.dataBits || 8,
        stopBits: config.stopBits || 1,
        parity: config.parity || 'none',
      });

      this.keepReading = true;
      callbacks.onStatusChange(
        'connected',
        `Connected via USB/Serial (${config.baudRate} baud, ${config.protocol.toUpperCase()})`
      );

      const textDecoder = new TextDecoderStream();
      this.port.readable.pipeTo(textDecoder.writable).catch(() => {});
      this.reader = textDecoder.readable.getReader();

      let buffer = '';
      while (this.keepReading && this.reader) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          buffer += value;
          const lines = buffer.split(/[\r\n]+/);
          buffer = lines.pop() || '';
          for (const line of lines) {
            const parsed = parseScaleProtocolFrame(line, config.protocol, config.defaultUnit);
            if (parsed) {
              callbacks.onReading({
                ...parsed,
                timestamp: Date.now(),
                isSimulated: false,
              });
            }
          }
        }
      }
    } catch (err) {
      const classified = classifyHardwareError('serial', err);
      const nextStatus: ScaleConnectionStatus =
        classified.kind === 'permissions_policy_blocked'
          ? 'policy_blocked'
          : classified.kind === 'user_cancelled'
          ? 'disconnected'
          : 'error';
      callbacks.onStatusChange(
        nextStatus,
        `${classified.message}${classified.recommendedAlternative ? ` ${classified.recommendedAlternative}` : ''}`
      );
    }
  }

  async disconnect(): Promise<void> {
    this.keepReading = false;
    try {
      if (this.reader) {
        await this.reader.cancel();
        this.reader.releaseLock();
        this.reader = null;
      }
      if (this.port) {
        await this.port.close();
        this.port = null;
      }
    } catch {
      // Ignore port close cleanup error
    }
    this.callbacks?.onStatusChange('disconnected', 'Serial scale disconnected');
  }

  async sendCommand(cmd: string): Promise<void> {
    if (!this.port?.writable) return;
    const writer = this.port.writable.getWriter();
    try {
      await writer.write(new TextEncoder().encode(cmd));
    } finally {
      writer.releaseLock();
    }
  }

  async zero(): Promise<void> {
    await this.sendCommand('Z\r\n');
  }

  async tare(): Promise<void> {
    await this.sendCommand('T\r\n');
  }
}

/**
 * Adapter 2: Real Web Bluetooth API (BLE Scales)
 */
export class WebBluetoothScaleAdapter implements WeighingScaleAdapter {
  readonly id = 'bluetooth';
  readonly label = 'Bluetooth Scale (Web Bluetooth GATT)';
  readonly isSimulated = false;

  private device: any = null;
  private callbacks: ScaleAdapterCallbacks | null = null;

  isSupported(): boolean {
    return probeBrowserHardwareFeature('bluetooth').usable;
  }

  async connect(config: ScaleConfig, callbacks: ScaleAdapterCallbacks): Promise<void> {
    this.callbacks = callbacks;
    const probe = probeBrowserHardwareFeature('bluetooth');
    if (!probe.usable) {
      const nextStatus: ScaleConnectionStatus =
        probe.state === 'permissions_policy_blocked' ? 'policy_blocked' : 'unsupported';
      callbacks.onStatusChange(
        nextStatus,
        `${probe.reason}${probe.recommendedAlternative ? ` ${probe.recommendedAlternative}` : ''}`
      );
      return;
    }

    try {
      callbacks.onStatusChange('connecting', 'Scanning for compatible Bluetooth weighing scales...');
      const bt = (navigator as any).bluetooth;
      this.device = await bt.requestDevice({
        filters: [{ services: [0x181d] }], // Standard Bluetooth Weight Scale Service UUID
        optionalServices: [0xffe0, '0000ffe0-0000-1000-8000-00805f9b34fb'],
      });
      const server = await this.device.gatt.connect();
      callbacks.onStatusChange(
        'connected',
        `Bluetooth scale paired: ${this.device.name || 'BLE Scale'}`
      );

      try {
        const service = await server.getPrimaryService(0x181d);
        const characteristic = await service.getCharacteristic(0x2a9d);
        await characteristic.startNotifications();
        characteristic.addEventListener('characteristicvaluechanged', (event: any) => {
          const dv: DataView = event.target.value;
          if (dv && dv.byteLength >= 3) {
            const flags = dv.getUint8(0);
            const isImperial = (flags & 0x01) !== 0;
            const rawWeight = dv.getUint16(1, true);
            const kg = isImperial ? rawWeight * 0.01 * 0.453592 : rawWeight * 0.005;
            callbacks.onReading({
              weight: Number(kg.toFixed(3)),
              unit: config.defaultUnit === 'g' ? 'g' : 'kg',
              stable: true,
              rawFrame: `BLE_0x2A9D:${rawWeight}`,
              timestamp: Date.now(),
              isSimulated: false,
            });
          }
        });
      } catch {
        callbacks.onStatusChange(
          'error',
          'Device paired, but standard Weight Measurement characteristic (0x2A9D) was not exposed. Vendor-specific GATT profile required.'
        );
      }
    } catch (err) {
      const classified = classifyHardwareError('bluetooth', err);
      const nextStatus: ScaleConnectionStatus =
        classified.kind === 'permissions_policy_blocked'
          ? 'policy_blocked'
          : classified.kind === 'user_cancelled'
          ? 'disconnected'
          : 'error';
      callbacks.onStatusChange(
        nextStatus,
        `${classified.message}${classified.recommendedAlternative ? ` ${classified.recommendedAlternative}` : ''}`
      );
    }
  }

  async disconnect(): Promise<void> {
    try {
      if (this.device?.gatt?.connected) {
        this.device.gatt.disconnect();
      }
    } catch {
      // ignore
    }
    this.device = null;
    this.callbacks?.onStatusChange('disconnected', 'Bluetooth scale disconnected');
  }

  async zero(): Promise<void> {
    // Hardware BLE zero requires vendor-specific write characteristic
  }

  async tare(): Promise<void> {
    // Hardware BLE tare requires vendor-specific write characteristic
  }
}

/**
 * Adapter 3: Network / Local Bridge WebSocket Scale Adapter
 */
export class NetworkScaleAdapter implements WeighingScaleAdapter {
  readonly id = 'network';
  readonly label = 'Network / Local Bridge Scale (WebSocket)';
  readonly isSimulated = false;

  private ws: WebSocket | null = null;
  private callbacks: ScaleAdapterCallbacks | null = null;

  isSupported(): boolean {
    return typeof WebSocket !== 'undefined';
  }

  async connect(config: ScaleConfig, callbacks: ScaleAdapterCallbacks): Promise<void> {
    this.callbacks = callbacks;
    if (!config.networkEndpoint || !/^wss?:\/\//i.test(config.networkEndpoint)) {
      callbacks.onStatusChange('error', 'Enter a valid ws:// or wss:// scale bridge endpoint.');
      return;
    }
    try {
      callbacks.onStatusChange('connecting', `Connecting to ${config.networkEndpoint}...`);
      this.ws = new WebSocket(config.networkEndpoint);
      this.ws.onopen = () => {
        callbacks.onStatusChange('connected', `Connected to network scale bridge (${config.networkEndpoint})`);
      };
      this.ws.onmessage = (evt) => {
        const parsed = parseScaleProtocolFrame(String(evt.data), config.protocol, config.defaultUnit);
        if (parsed) {
          callbacks.onReading({
            ...parsed,
            timestamp: Date.now(),
            isSimulated: false,
          });
        }
      };
      this.ws.onerror = () => {
        callbacks.onStatusChange(
          'error',
          `Cannot reach scale bridge at ${config.networkEndpoint}. Verify local bridge service is running.`
        );
      };
      this.ws.onclose = () => {
        callbacks.onStatusChange('disconnected', 'Network scale bridge disconnected');
      };
    } catch (err) {
      callbacks.onStatusChange('error', err instanceof Error ? err.message : 'Network scale connection failed');
    }
  }

  async disconnect(): Promise<void> {
    this.ws?.close();
    this.ws = null;
  }

  async zero(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('ZERO');
  }

  async tare(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('TARE');
  }
}

/**
 * Adapter 4: Built-in Hardware Simulator (Clearly Labeled for Testing Without Physical Hardware)
 */
export class SimulatedScaleAdapter implements WeighingScaleAdapter {
  readonly id = 'simulator';
  readonly label = 'Simulated Electronic Scale (Testing Mode)';
  readonly isSimulated = true;

  private timer: ReturnType<typeof setInterval> | null = null;
  private callbacks: ScaleAdapterCallbacks | null = null;
  private targetGrossKg = 0;
  private tareOffsetKg = 0;
  private unstableTicks = 0;
  private unit: 'kg' | 'g' = 'kg';

  isSupported(): boolean {
    return true;
  }

  async connect(config: ScaleConfig, callbacks: ScaleAdapterCallbacks): Promise<void> {
    this.callbacks = callbacks;
    this.unit = config.defaultUnit || 'kg';
    callbacks.onStatusChange(
      'connected',
      'Simulator Active — No physical scale connected (Testing Mode)'
    );
    this.emitReading();
    this.timer = setInterval(() => this.emitReading(), 400);
  }

  setSimulatedWeightKg(kg: number, simulateSettle = true): void {
    this.targetGrossKg = Math.max(0, kg);
    this.unstableTicks = simulateSettle ? 2 : 0;
    this.emitReading();
  }

  private emitReading(): void {
    if (!this.callbacks) return;
    let netKg = Math.max(0, this.targetGrossKg - this.tareOffsetKg);
    let stable = true;
    if (this.unstableTicks > 0) {
      this.unstableTicks -= 1;
      const jitter = (Math.random() - 0.5) * 0.04;
      netKg = Math.max(0, netKg + jitter);
      stable = false;
    }

    const displayWeight =
      this.unit === 'g' ? Math.round(netKg * 1000) : Number(netKg.toFixed(3));
    const prefix = stable ? 'ST,GS,' : 'US,GS,';
    const rawFrame = `${prefix}+${displayWeight.toFixed(this.unit === 'kg' ? 3 : 0)}${this.unit}`;

    this.callbacks.onReading({
      weight: displayWeight,
      unit: this.unit,
      stable,
      rawFrame,
      timestamp: Date.now(),
      isSimulated: true,
    });
  }

  async disconnect(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.callbacks?.onStatusChange('disconnected', 'Simulator stopped');
  }

  async zero(): Promise<void> {
    this.targetGrossKg = 0;
    this.tareOffsetKg = 0;
    this.unstableTicks = 0;
    this.emitReading();
  }

  async tare(): Promise<void> {
    this.tareOffsetKg = this.targetGrossKg;
    this.unstableTicks = 0;
    this.emitReading();
  }
}

/**
 * Adapter 5: Android Native Kotlin Hardware Bridge Scale Adapter
 * Connects to real USB-Serial (CH340/CP210x/FTDI/PL2303), RS232-to-USB, and Bluetooth Classic SPP
 * weighing scales on Android via `window.BizBillAndroidHardware` (`BizBillHardwareBridge.kt`).
 */
export class AndroidNativeScaleAdapter implements WeighingScaleAdapter {
  readonly id = 'android_native';
  readonly label = 'Android Native Hardware Scale (USB-Serial / RS232 / Bluetooth SPP)';
  readonly isSimulated = false;

  private callbacks: ScaleAdapterCallbacks | null = null;
  private activeConfig: ScaleConfig | null = null;

  isSupported(): boolean {
    const bridge = getAndroidNativeBridge();
    return Boolean(bridge && typeof bridge.connectScale === 'function');
  }

  async connect(config: ScaleConfig, callbacks: ScaleAdapterCallbacks): Promise<void> {
    this.callbacks = callbacks;
    this.activeConfig = config;

    const bridge = getAndroidNativeBridge();
    if (!bridge || typeof bridge.connectScale !== 'function') {
      callbacks.onStatusChange(
        'unsupported',
        'Android Native Hardware Bridge (window.BizBillAndroidHardware) is not detected. Open BizBill Pro inside the Kotlin Android WebView host app (android-bridge/MainActivity.kt) to connect USB-Serial, RS232, or Bluetooth Classic SPP weighing scales on Android.'
      );
      return;
    }

    try {
      callbacks.onStatusChange(
        'connecting',
        'Scanning Android USB-Serial / Bluetooth Classic SPP scale devices...'
      );

      // Find first available USB-Serial or Bluetooth SPP device from native bridge
      let targetTransport = 'usb_serial';
      let targetAddress = '';
      try {
        const usbList = JSON.parse(bridge.listUsbSerialDevices?.() || '[]');
        if (Array.isArray(usbList) && usbList.length > 0) {
          targetTransport = 'usb_serial';
          targetAddress = usbList[0].address || usbList[0].id || '';
        } else {
          const btList = JSON.parse(bridge.listBluetoothPrinters?.() || '[]');
          if (Array.isArray(btList) && btList.length > 0) {
            targetTransport = 'bluetooth_spp';
            targetAddress = btList[0].address || btList[0].id || '';
          }
        }
      } catch {
        // Native bridge may still accept empty address to auto-pick first attached USB device
      }

      // Register live native frame & disconnect callbacks on window
      if (typeof window !== 'undefined') {
        const w = window as unknown as Record<string, unknown>;
        w.__bizbillNativeScaleFrame = (rawFrame: string) => {
          if (!this.callbacks || !this.activeConfig) return;
          const parsed = parseScaleProtocolFrame(
            String(rawFrame || ''),
            this.activeConfig.protocol,
            this.activeConfig.defaultUnit
          );
          if (parsed) {
            this.callbacks.onReading({
              ...parsed,
              timestamp: Date.now(),
              isSimulated: false,
            });
          }
        };
        w.__bizbillNativeScaleDisconnected = (reason?: string) => {
          this.callbacks?.onStatusChange(
            'disconnected',
            reason || 'Android native scale disconnected.'
          );
        };
      }

      const rawResult = bridge.connectScale(
        targetTransport,
        targetAddress,
        config.baudRate || 9600,
        config.protocol || 'generic_ascii'
      );
      const parsed = JSON.parse(rawResult || '{}');
      if (!parsed?.ok) {
        callbacks.onStatusChange(
          'error',
          parsed?.error || 'Android native bridge could not open the weighing scale port.'
        );
        return;
      }

      callbacks.onStatusChange(
        'connected',
        `Connected via Android Native Bridge (${targetTransport}, ${config.baudRate} baud): ${parsed.name || targetAddress || 'Hardware Scale'}`
      );
    } catch (err) {
      callbacks.onStatusChange(
        'error',
        err instanceof Error ? err.message : 'Android native scale connection failed.'
      );
    }
  }

  async disconnect(): Promise<void> {
    try {
      getAndroidNativeBridge()?.disconnectScale?.();
    } catch {
      // ignore
    }
    this.callbacks?.onStatusChange('disconnected', 'Android native scale disconnected');
  }

  async zero(): Promise<void> {
    try {
      getAndroidNativeBridge()?.sendScaleCommand?.('Z\r\n');
    } catch {
      // ignore
    }
  }

  async tare(): Promise<void> {
    try {
      getAndroidNativeBridge()?.sendScaleCommand?.('T\r\n');
    } catch {
      // ignore
    }
  }
}

export function createScaleAdapter(type: ScaleConfig['connectionType']): WeighingScaleAdapter {
  switch (type) {
    case 'serial_usb':
      return new WebSerialScaleAdapter();
    case 'bluetooth':
      return new WebBluetoothScaleAdapter();
    case 'network':
      return new NetworkScaleAdapter();
    case 'android_native':
      return new AndroidNativeScaleAdapter();
    case 'simulator':
    default:
      return new SimulatedScaleAdapter();
  }
}
