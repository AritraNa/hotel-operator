import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Azzurro | Hotel operations",
  description: "A live operations desk for the Azzurro hotel day.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
