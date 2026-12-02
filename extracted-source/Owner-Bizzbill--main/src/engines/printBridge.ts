/**
 * Reliable same-origin HTML print bridge for Receipts (58mm/80mm/A5/A4)
 * and Multi-Label Barcode Sheets/Rolls.
 *
 * Uses a hidden same-origin iframe populated with `srcdoc` HTML (NOT a blob PDF URL),
 * waits for all images/barcodes/QRs to decode, and triggers `contentWindow.print()`
 * cleanly without clipping inside modals or printing surrounding dashboard chrome.
 */

export interface PrintHtmlResult {
  triggered: boolean;
  inEmbeddedFrame: boolean;
  error?: string;
}

export function isRunningInIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export async function printHtmlDocument(htmlDoc: string): Promise<PrintHtmlResult> {
  const inEmbeddedFrame = isRunningInIframe();

  // Remove any previous print bridge iframe
  const existing = document.getElementById('bizbill-html-print-bridge');
  if (existing) existing.remove();

  const iframe = document.createElement('iframe');
  iframe.id = 'bizbill-html-print-bridge';
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.left = '-9999px';
  iframe.style.top = '0';
  iframe.style.width = '900px';
  iframe.style.height = '700px';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  iframe.style.border = '0';

  document.body.appendChild(iframe);

  return new Promise<PrintHtmlResult>((resolve) => {
    let settled = false;
    let started = false;

    const finish = (result: PrintHtmlResult) => {
      if (settled) return;
      settled = true;
      // Leave iframe mounted briefly so print spooler reads DOM, then clean up
      setTimeout(() => {
        iframe.remove();
      }, 60_000);
      resolve(result);
    };

    const runPrint = async () => {
      if (started || settled) return;
      started = true;
      try {
        const win = iframe.contentWindow;
        const doc = iframe.contentDocument;
        if (!win || !doc) {
          finish({ triggered: false, inEmbeddedFrame, error: 'Print frame unavailable' });
          return;
        }

        // Wait for all inline images (logos, UPI QR, barcode PNGs) to finish loading
        const imgs = Array.from(doc.querySelectorAll('img'));
        await Promise.all(
          imgs.map(
            (img) =>
              new Promise<void>((res) => {
                if (img.complete && img.naturalWidth > 0) {
                  res();
                  return;
                }
                const timeout = setTimeout(res, 2500);
                img.onload = () => {
                  clearTimeout(timeout);
                  res();
                };
                img.onerror = () => {
                  clearTimeout(timeout);
                  res();
                };
              })
          )
        );

        // Wait for fonts if supported, then let layout settle before opening print dialog
        if (doc.fonts && typeof doc.fonts.ready?.then === 'function') {
          await Promise.race([doc.fonts.ready, new Promise((r) => setTimeout(r, 800))]);
        }
        await new Promise((r) => setTimeout(r, 150));
        win.focus();
        win.print();
        finish({ triggered: true, inEmbeddedFrame });
      } catch (err) {
        finish({
          triggered: false,
          inEmbeddedFrame,
          error: err instanceof Error ? err.message : 'Browser print dialog blocked',
        });
      }
    };

    iframe.onload = () => {
      void runPrint();
    };

    // Write full self-contained HTML into the same-origin iframe
    try {
      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (doc) {
        doc.open();
        doc.write(htmlDoc);
        doc.close();
        // Some browsers do not re-fire onload after document.write; guard with fallback timer
        setTimeout(() => {
          if (!started && !settled) void runPrint();
        }, 250);
      } else {
        iframe.srcdoc = htmlDoc;
      }
    } catch {
      iframe.srcdoc = htmlDoc;
    }
  });
}

export function escapeHtml(str: string): string {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
