# BizBill Pro — Thermal Printer Rebuild Notes

## Scope

This rebuild targets thermal receipt printing. It does not introduce receipt templates. The receipt content remains driven by the saved receipt settings and invoice data, while the thermal engine uses ESC/POS commands supported by the selected transport/printer.

## Direct Android thermal transports

- Bluetooth Classic SPP/RFCOMM through the BizBill Pro Kotlin bridge.
- USB Printer-Class bulk OUT and supported USB-Serial adapters through the BizBill Pro Kotlin bridge.
- Wi-Fi/Ethernet raw ESC/POS TCP socket through the BizBill Pro Kotlin bridge (default port 9100; configurable in Thermal Printer settings).
- The thermal receipt path no longer offers RawBT WebSocket or a local print-service/companion-app route.

The direct Wi-Fi socket requires the BizBill Pro Android APK and a printer that accepts raw ESC/POS over TCP. A browser/PWA cannot open arbitrary TCP sockets. Network printers that only expose IPP, AirPrint, Mopria, or a vendor-specific protocol are not automatically compatible with raw ESC/POS TCP.

## Functional thermal controls

- 58mm / 80mm paper width.
- Printer Font A/B character sizing (compact / normal / large).
- Density commands, with printer-model support varying by firmware.
- ESC/POS line spacing.
- Paper feed after the receipt.
- Automatic full cut, automatic partial cut, or no automatic cut/manual tear.
- Native ESC/POS QR or raster QR fallback.
- Monochrome logo and extra artwork raster printing.
- Text alignment, wrapping, item columns, totals, receipt notes, custom header/footer text and stamp text.
- Unsupported Unicode/script glyphs are raster-rendered in the Android/browser canvas path instead of being silently stripped. Font availability and printer dot width still affect the final glyph appearance.

## CSS compatibility

The Vite production build now converts emitted `oklch()` CSS color values to sRGB `rgb()`/`rgba()` values for older WebViews and print engines.

## Important platform distinction

This change removes third-party print-service dependence from the **thermal receipt path**. A4/A5 PDF document printing remains on Android's standard Print Framework and may still require a compatible Android printer service/driver. It is a separate document-printing workflow and has not been replaced by raw ESC/POS.

## Validation status

- TypeScript/TSX syntax parsing: passed for the modified source files.
- Full dependency install/build/typecheck: not completed in this environment because `npm install` timed out and project dependencies were not available locally.
- Android Gradle/APK build: not run locally because an Android SDK/project build environment is not available here. The repository's GitHub Actions workflow remains the APK build path and has been versioned to 1.0.13 / versionCode 910.
- Physical validation: not yet performed. Bluetooth, USB/OTG, Wi-Fi TCP, full/partial cutter behaviour, 58mm/80mm alignment and multilingual raster output still need testing with the actual printer models.
