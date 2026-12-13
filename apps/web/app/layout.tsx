import type { Metadata } from "next";
import "@fontsource-variable/dm-sans";
import "./styles.css";
import "./documents.css";
import "./alerts.css";
import "./proofs.css";
import "./cash-handovers.css";
import "./reports.css";
import "./orders.css";
import "./effects.css";
import "leaflet/dist/leaflet.css";
import "./fleet.css";
import "./theme.css";
import "./dashboard.css";
export const metadata: Metadata = {
  title: "ACCADIO | Staff workspace",
  description:
    "The ACCADIO staff workspace. Sign in to your authorized operations.",
  robots: { index: false, follow: false },
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
