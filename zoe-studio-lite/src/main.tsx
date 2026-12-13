import React from "react";
import ReactDOM from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import App from "./App";
import ProjectorView from "./ProjectorView";
import "./index.css";

const isProjectorWindow = () => {
  if (
    new URLSearchParams(window.location.search).get("view") === "projector"
  ) {
    return true;
  }

  if (!isTauri()) return false;

  try {
    return getCurrentWebviewWindow().label === "projector";
  } catch {
    return false;
  }
};

const isProjector = isProjectorWindow();

if (isTauri()) document.documentElement.classList.add("tauri");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isProjector ? <ProjectorView /> : <App />}
  </React.StrictMode>,
);
