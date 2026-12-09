import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { createClient } from "./client";
import "./styles.css";

// One worker for the whole page, created outside React so StrictMode
// double renders do not start two engines.
const client = createClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);
