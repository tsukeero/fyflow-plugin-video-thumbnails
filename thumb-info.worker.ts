// The `GetThumbInfo` Worker: the JSON the service wrote into a JPEG's comment (COM) segment, read back from the file,
// for a Flow that has a thumbnail, a frame or a scene's frame but not the result that made it. The image is the Task
// input when it is a path, else the path at `pathKey` in it, so in a `map` over a listing it reads each item. An image
// without that JSON is a result (`found: false`), never a failure, so a Flow can route on it.
import { open } from "node:fs/promises";
import { allowedPath, type TaskEnvelope, type Worker, type WorkerContext } from "fyflow-plugin-sdk";
import { valueAt } from "./formats.ts";
import { metadataOf } from "./output.ts";

/**
 * How much of the file is read: the service writes its COM segment (at most 64 KiB) right after the JFIF header, so
 * it is always in the first bytes, and an image of any size is read no further.
 */
const HEAD_BYTES = 256 * 1024;

export interface Settings {
  pathKey?: string;
}

export interface ThumbInfoResult {
  /** The image's path. */
  path: string;
  /** Whether it has the service's metadata. */
  found: boolean;
  /**
   * The metadata, as the service wrote it: for a thumbnail `{ video, fingerprint, duration, size, frames, … }`, for
   * an `ExtractFrames` frame `{ video, fingerprint, duration, index, timestamp_requested, timestamp_actual }`, for a
   * `DetectScenes` frame `{ video, fingerprint, duration, index, scene, target, timestamp }`.
   */
  metadata?: Record<string, unknown>;
  /** Why it has none. */
  reason?: string;
}

export default class GetThumbInfo implements Worker<Settings, unknown, ThumbInfoResult> {
  async run(envelope: TaskEnvelope<Settings>, context: WorkerContext): Promise<ThumbInfoResult> {
    const { pathKey = "path" } = envelope.settings;
    context.signal.throwIfAborted();
    const { input } = envelope;
    const path = typeof input === "string" ? input : valueAt(input, pathKey);
    if (typeof path !== "string")
      throw new Error(
        `No path at \`${pathKey}\` in the Task input: set \`pathKey\` to where the path is, or give the Node a Transform that puts it there`,
      );
    // As with IsVideo, a file out of the Task's Allowed roots, or none at all, fails the Task: there is nothing to say
    // about an image that can't be read.
    const readable = await allowedPath(envelope.settings.roots, path, "read");
    const head = await headOf(readable).catch((error: NodeJS.ErrnoException) => {
      throw new Error(`Can't read "${path}" (${error.code ?? error.message})`);
    });
    return { path, ...infoOf(head) };
  }
}

async function headOf(path: string): Promise<Uint8Array> {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await file.read(buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/** What the first bytes of an image say: its metadata, or why it has none. */
export function infoOf(head: Uint8Array): Omit<ThumbInfoResult, "path"> {
  if (head[0] !== 0xff || head[1] !== 0xd8)
    return {
      found: false,
      reason:
        head[0] === 0x89 && head[1] === 0x50
          ? "a PNG: the service writes no metadata into PNGs"
          : "not a JPEG",
    };
  const metadata = metadataOf(head);
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata))
    return { found: false, reason: "no metadata from the thumbnail service in its comment" };
  return { found: true, metadata: metadata as Record<string, unknown> };
}
