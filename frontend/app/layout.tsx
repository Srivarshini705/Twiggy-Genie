import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Twiggy Genie',
  description: 'Find food that fits your preferences and order safely.',
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || 'https://twiggy-genie-eta-beige.vercel.app'),
  openGraph: {
    title: 'Twiggy Genie',
    description: 'Find food that fits your preferences and order safely.',
    siteName: 'Twiggy Genie',
    type: 'website',
    images: ['/icon.svg'],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
