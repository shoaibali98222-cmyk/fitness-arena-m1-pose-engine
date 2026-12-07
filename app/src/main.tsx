import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider, createBrowserRouter } from "react-router-dom";
import "./index.css";
import { appRoutes } from "./App.tsx";
import { AuthProvider } from "./auth/AuthProvider.tsx";

// Data router: required so the live workout can block navigation (useBlocker) while a workout is unfinished.
const router = createBrowserRouter(appRoutes);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  </StrictMode>,
);
