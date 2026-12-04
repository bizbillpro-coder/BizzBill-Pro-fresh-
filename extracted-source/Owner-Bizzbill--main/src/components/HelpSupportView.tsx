import React from 'react';
import { AlertCircle, Barcode, Mail, Phone, Printer, Receipt, RefreshCw, ShieldCheck } from 'lucide-react';

const supportTopics = [
  {
    icon: ShieldCheck,
    title: 'Login & account problems',
    body: 'Use the Shop ID and staff login credentials provided by your administrator. Public self-registration is disabled. Never share your password with anyone.',
  },
  {
    icon: Receipt,
    title: 'Billing & invoice troubleshooting',
    body: 'Note the invoice number, date, and the action that failed. Check whether the device is online or whether the invoice is waiting in the offline sync queue.',
  },
  {
    icon: Printer,
    title: 'Printer setup',
    body: 'Check the selected connection type, printer power, paper width, and connection status. Bluetooth, Wi-Fi/LAN, and USB/OTG support depends on the printer model and supported ESC/POS or device protocol.',
  },
  {
    icon: Barcode,
    title: 'Barcode scanner',
    body: 'Most USB/Bluetooth HID scanners work as keyboard input. Keep the product search field ready if your scanner does not automatically focus it.',
  },
  {
    icon: RefreshCw,
    title: 'Offline & sync',
    body: 'Reconnect to a stable internet connection and allow pending records to sync. Do not uninstall the app or clear its storage while unsynced work remains.',
  },
  {
    icon: AlertCircle,
    title: 'Subscription renewal',
    body: 'Shop users cannot renew subscriptions inside the app. Contact the BizBill Pro administrator for renewal, extension, or reactivation.',
  },
];

export const HelpSupportView: React.FC<{ shopName?: string }> = ({ shopName }) => (
  <div className="max-w-5xl mx-auto space-y-5">
    <div>
      <h2 className="text-xl font-bold text-slate-900 dark:text-white">Help & Support</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        Guidance for {shopName || 'your shop'} and a direct way to contact the BizBill Pro administrator.
      </p>
    </div>

    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {supportTopics.map(({ icon: Icon, title, body }) => (
        <section key={title} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Icon className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            {title}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{body}</p>
        </section>
      ))}
    </div>

    <section className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/20 p-4 space-y-3">
      <div>
        <h3 className="text-sm font-bold text-slate-900 dark:text-white">Contact administrator</h3>
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">For account access, subscription renewal, setup assistance, or unresolved issues.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <a href="tel:6391004929" className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700">
          <Phone className="w-4 h-4" /> Call 6391004929
        </a>
        <a href="mailto:bchiranth90@gmail.com" className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
          <Mail className="w-4 h-4" /> Email administrator
        </a>
      </div>
      <div className="text-xs text-slate-600 dark:text-slate-300">
        <div><strong>Administrator:</strong> MR.CHIRANTH.B</div>
        <div><strong>Email:</strong> bchiranth90@gmail.com</div>
        <div><strong>Phone:</strong> 6391004929</div>
      </div>
    </section>
  </div>
);
