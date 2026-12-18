import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

// A shared report address (/r/<token>) is a secret: the page that serves it must say, in its own response headers, that nothing
// loaded by it may carry the address as a referrer. A <meta> tag is read too late for scripts the browser has already started to
// fetch. Any other host that serves the app (nginx, a CDN) must set the same two headers for /r/*.
const sharedReportHeaders = () => (req, res, next) => {
  if (/^\/r\/[^/]/.test(req.url || "")) {
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  next();
};
const privateSharedReports = {
  name: "private-shared-reports",
  configureServer: (server) => { server.middlewares.use(sharedReportHeaders()); },
  configurePreviewServer: (server) => { server.middlewares.use(sharedReportHeaders()); },
};

export default defineConfig({
  plugins: [
    privateSharedReports,
    react(),
    tailwindcss(),
  ],

  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:5000",
        changeOrigin: true,
      },
      // Live messaging connection (Socket.IO), used when VITE_API_URL is relative.
      "/socket.io": {
        target: "http://localhost:5000",
        changeOrigin: true,
        ws: true,
      },
    },
  },
});