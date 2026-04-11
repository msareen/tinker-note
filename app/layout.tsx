import type { Metadata, Viewport } from 'next'
import AuthProvider from '@/components/AuthProvider'
import { getCustomization } from '@/lib/customization'
import './globals.css'

export async function generateMetadata(): Promise<Metadata> {
  const { appName, appDescription } = getCustomization()
  return {
    title: appName,
    description: appDescription,
    manifest: '/manifest.json',
    icons: {
      apple: '/icons/192x192.png',
    },
  }
}

export const viewport: Viewport = {
  themeColor: '#0f0f0f',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var theme = localStorage.getItem('theme');
                  if (theme === 'sepia' || theme === 'high-contrast') {
                    document.documentElement.classList.add(theme);
                  } else if (theme === 'dark' || ((!theme || theme === 'system') && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
                    document.documentElement.classList.add('dark');
                  }
                } catch(e) {}
              })();
            `,
          }}
        />
      </head>
      <body suppressHydrationWarning>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  )
}
