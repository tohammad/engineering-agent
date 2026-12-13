import { saveBlob } from "../api";

/** Chrome and Edge can crop a tab capture to one element. Elsewhere the whole tab is captured. */
interface CropTargetStatic { fromElement(element: Element): Promise<unknown> }
type CroppableTrack = MediaStreamTrack & { cropTo?: (target: unknown) => Promise<void> };

export const canCapture = () => typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getDisplayMedia);

/**
 * Saves a picture of an element as a PNG. A page cannot read the pixels of a frame from another origin, so this asks the browser to share the
 * current tab for a moment (the person picks "this tab" once) and cuts the element out of what it sees. Nothing leaves the browser.
 */
export async function captureElement(element: HTMLElement, name: string): Promise<void> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "browser" }, audio: false, preferCurrentTab: true, selfBrowserSurface: "include" } as DisplayMediaStreamOptions);
  try {
    const [track] = stream.getVideoTracks() as CroppableTrack[];
    const CropTarget = (window as unknown as { CropTarget?: CropTargetStatic }).CropTarget;
    let cropped = false;
    if (CropTarget && track.cropTo) {
      try {
        await track.cropTo(await CropTarget.fromElement(element));
        cropped = true;
      } catch {
        cropped = false;
      }
    }
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    // The first frames can still be the uncropped tab, so wait until the picture settles.
    await new Promise((resolve) => setTimeout(resolve, 350));
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The picture could not be made.");
    saveBlob(blob, `${name.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "screenshot"}${cropped ? "" : "-page"}.png`);
  } finally {
    stream.getTracks().forEach((item) => item.stop());
  }
}
