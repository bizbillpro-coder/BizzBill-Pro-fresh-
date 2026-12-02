# BizBill Pro — Android Native Hardware Bridge & Thermal Printer Guide

## Why a Native Bridge Is Needed on Android

1. **Embedded Preview Permissions Policy**: Inside embedded iframes (such as Google AI Studio Preview), the browser's Permissions Policy blocks `navigator.serial`, `navigator.usb`, and `navigator.bluetooth`. BizBill Pro detects this upfront (`src/engines/hardwarePermissions.ts`) and never loops `requestPort()` calls.
2. **Bluetooth Classic (SPP) Thermal Printers**: Most 58mm/80mm retail receipt printers (RPP02N, MPT-II, Shreyans, Everycom, Rugtek, TVS, Xprinter) use **Bluetooth Classic SPP (RFCOMM)** rather than Bluetooth Low Energy (BLE). Standard mobile browsers cannot open RFCOMM SPP sockets directly.
3. **Android USB-Serial & RS232 Weighing Scales**: Chrome on Android does not implement the Web Serial API (`navigator.serial`) for CH340/CP210x/FTDI/PL2303 USB-to-RS232 adapters.

---

## Direct BizBill Pro Printing (No Third-Party Print App)

Thermal receipt printing is performed by the native Kotlin bridge bundled in the BizBill Pro APK. Bluetooth Classic SPP, supported USB printer/serial transports, and Wi-Fi/LAN raw ESC/POS TCP sockets are opened by BizBill Pro itself. The thermal workflow does not use a third-party print-service or companion app. Wi-Fi/LAN requires a printer that accepts raw ESC/POS TCP (commonly port 9100).

## Native Kotlin Android Wrapper (Bluetooth Classic SPP + USB/OTG + Wi-Fi/LAN TCP)

Use the included Kotlin source files in `android-bridge/` when you need direct native access to **both** Bluetooth Classic SPP thermal printers **and** USB-OTG Serial / RS232 weighing scales & printers with zero third-party print apps:

1. Create a new **Empty Views Activity** Kotlin project in **Android Studio** (`minSdk = 26`, `targetSdk = 34`).
2. Add `maven { url = uri("https://jitpack.io") }` to `settings.gradle.kts`.
3. Add the dependencies from `android-bridge/build.gradle.kts.snippet` into `app/build.gradle.kts`.
4. Merge the permissions from `android-bridge/AndroidManifest-snippet.xml` into `app/src/main/AndroidManifest.xml`.
5. Copy `android-bridge/BizBillHardwareBridge.kt` and `android-bridge/MainActivity.kt` into `app/src/main/java/com/bizbillpro/hardware/`.
6. Set `bizBillAppUrl` in `MainActivity.kt` to your deployed BizBill Pro HTTPS URL and build/install the APK on your Android POS phone/tablet.
7. Inside BizBill Pro:
   - For **Printers**: Go to **Settings → Thermal Printer → Android Bluetooth Classic (SPP) → BizBill Native Kotlin WebView Bridge**, tap **Search / Refresh Android Paired Devices**, and tap **Connect** on your printer.
   - For **Weighing Scales**: Go to **Settings → Weighing Scale & Barcode Labels**, select **Android Native Bridge (Kotlin USB-Serial / RS232 / BT SPP)**, configure baud rate & protocol, and save.
