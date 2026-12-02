# BizBill Pro — Architecture, Deployment & Hardware Integration Guide

## 1. Platform & Architecture Overview
- **Unified Codebase**: React 19 + TypeScript + Vite + Tailwind CSS v4 + Progressive Web App (PWA) for Windows PCs, macOS, Android smartphones/tablets, and touchscreen POS counters.
- **Database & Multi-Tenant Isolation**: Firebase Authentication (Google Sign-In) + Cloud Firestore with strict `/tenants/{tenantId}/...` path isolation enforced by hardened ESLint-verified `firestore.rules`.
- **Offline-First Engine**: IndexedDB product/invoice/customer cache + idempotent outbox synchronization (`src/engines/offlineSync.ts`) + Workbox service worker precaching.
- **Financial Precision**: `decimal.js` arithmetic (`src/engines/financial.ts`) preventing IEEE-754 rounding errors across weight conversions, Indian GST (CGST/SGST/IGST), discounts, and decimal stock deductions.

## 2. Weight-Based Billing Architecture (Methods A, B, C)
1. **Method A — Manual Weight Entry**: Supports decimal entry with automatic compatible unit conversion (`g` ↔ `kg`, `ml` ↔ `l`, `pcs` ↔ `dozen`) and strict cross-family conversion guards.
2. **Method B — Electronic Weighing Scale Integration** (`src/engines/weighingScale.ts`):
   - **USB / RS232 Serial Adapter**: Uses browser Web Serial API (`navigator.serial`), configurable baud rate (2400–115200), data bits, stop bits, parity, and ASCII frame parsers (Generic ASCII, Essae, CAS, Mettler-Toledo, A&D).
   - **Bluetooth Adapter**: Uses Web Bluetooth GATT Weight Scale Service (`0x181D` / `0x2A9D`).
   - **Network Bridge Adapter**: Connects to local LAN/Wi-Fi TCP-to-WebSocket scale bridge (`ws://...`).
   - **Built-in Simulator**: Clearly labeled testing adapter with stability jitter, zero, tare, and weight presets.
   - **Hardware Validation Status**: Simulator and ASCII protocol parsers are covered by automated unit tests (`tests/weightBilling.test.ts`). **Physical hardware validation with a specific scale model is pending live equipment testing.**
3. **Method C — Weighing-Scale Barcode Labels** (`src/engines/barcodeScale.ts`):
   - Supports configurable EAN-13 and custom formats, prefix matching, product code offsets, weight/price field offsets, decimal placement, and EAN-13 check-digit validation.
   - Prevents double weight calculation when a barcode encodes the final price directly.

## 3. Bill & Receipt Designer (Settings → Bill & Receipt Designer)
- Toggle logo visibility, upload custom PNG/JPG/SVG logos or use monogram text marks.
- Adjust logo width/height/border-radius and placement area (`Top Center`, `Top Left`, `Top Right`, `Header Split`, `Center Watermark`).
- Thermal receipts use the connected printer's supported ESC/POS fonts and character sizes. Unsupported scripts are rasterized so entered text is not silently discarded. Thermal line spacing, paper width, density, feed and cutter controls are configured in the Thermal Printer panel.
- Customize header titles, taglines, promo banners, ornamental dividers, decorative stamps (`PAID`, `GST COMPLIANT`, custom text), extra artwork PNGs (FSSAI/ISO badges, signatures), and dynamic UPI QR codes.
- Print cleanly on **58mm thermal**, **80mm thermal**, **A5**, **A4**, and **Custom** widths or export directly to PDF and WhatsApp.

## 4. Android APK & Windows Desktop Build
- **Web / PWA (Instant Install)**: Click **Install App** in the top bar on Chrome/Edge (Windows/Android) or Safari Add to Home Screen (iOS) for standalone desktop/mobile installation with offline support.
- **Android APK (GitHub Actions)**: Push to GitHub to run `.github/workflows/ci-and-android-apk.yml`, which executes typecheck, Vitest tests, Firestore rules ESLint, web build, and Capacitor Android Gradle build to emit a downloadable `app-debug.apk` artifact (add keystore signing secrets for release APK).
- **Windows Desktop**: Install directly as a Chromium Edge/Chrome desktop PWA (supports Web Serial USB/RS232 scales & USB thermal printers natively) or wrap `dist/` with Electron/Tauri.
