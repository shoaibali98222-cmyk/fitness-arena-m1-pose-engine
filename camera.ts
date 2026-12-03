export type Facing = "user" | "environment";

export interface CameraHandle {
  settings: { width: number; height: number; frameRate: number | null; facingMode: string | null; label: string };
  stop(): void;
}

/**
 * Opens the camera and plays it into `video`. Video stays in the page: it is never recorded,
 * uploaded or drawn anywhere except the on-screen preview. Errors are thrown raw and described by ui-logic.
 */
export async function openCamera(video: HTMLVideoElement, facing: Facing): Promise<CameraHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
    audio: false,
  });
  const stop = () => {
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  try {
    video.srcObject = stream;
    await video.play();
    if (!video.videoWidth) {
      await new Promise<void>((resolve) => {
        video.addEventListener("loadedmetadata", () => resolve(), { once: true });
        setTimeout(resolve, 2000);
      });
    }
  } catch (err) {
    stop();
    throw err;
  }
  const track = stream.getVideoTracks()[0];
  const s = track.getSettings();
  return {
    settings: {
      width: video.videoWidth || s.width || 0,
      height: video.videoHeight || s.height || 0,
      frameRate: s.frameRate ?? null,
      facingMode: s.facingMode ?? null,
      label: track.label,
    },
    stop,
  };
}
