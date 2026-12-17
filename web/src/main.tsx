import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource/instrument-serif/400-italic.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./mobile.css";
import "./theme.css";
import "./gaming.css";
import "./autoUpdate";

const container = document.getElementById("root");
if (!container) throw new Error("Root element was not found.");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
