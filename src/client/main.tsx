import React from "react";
import ReactDOM from "react-dom/client";
import "maplibre-gl/dist/maplibre-gl.css";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import "./styles.css";

// Recover once if a freshly deployed release invalidated a lazy-loaded JS chunk hash.
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    const key = "eye-radar-preload-reload-at";
    try {
      const last = Number(window.sessionStorage.getItem(key) || "0");
      if (Date.now() - last > 30_000) {
        window.sessionStorage.setItem(key, String(Date.now()));
        event.preventDefault();
        window.location.reload();
      }
    } catch {}
  });
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
