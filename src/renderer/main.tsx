import React from "react";
import { createRoot } from "react-dom/client";
import App from "./SingleCaseWorkspace";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Renderer root element #root was not found.");
}

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
