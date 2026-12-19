import { useSyncExternalStore } from "react";
import { IDLE_VIEW, type CameraView } from "./camera-status.ts";

interface ViewSource {
  subscribe(fn: () => void): () => void;
  getView(): CameraView;
}

const noopSubscribe = () => () => {};
const idle = () => IDLE_VIEW;

/** The match camera's current view. The camera only publishes when something visible changed, so this re-renders rarely. */
export function useCameraView(source: ViewSource | null, fallback: CameraView = IDLE_VIEW): CameraView {
  return useSyncExternalStore(
    source ? source.subscribe : noopSubscribe,
    source ? source.getView : () => fallback,
    source ? idle : () => fallback,
  );
}
