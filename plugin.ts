// `fyflow-ext.video-thumbnail`: video thumbnails and contact sheets, frames and scene cuts, made by a thumbs-collage
// service the Workers share beside the Host. Every option may be a Node setting or a field of the Task input; a setting wins. fyflow's schema
// subset cannot say which fields go with which mode, so the settings schema lists them all and the Worker checks the
// merged options itself (./options.ts).
import { CPU_GROUP, DISK_GROUP, definePlugin } from "fyflow-plugin-sdk";
import { dataOf } from "./data.ts";
import { VIDEO_EXTENSIONS } from "./formats.ts";
import { status } from "./status.ts";

const absolutePath = (description: string) => ({ type: "string", minLength: 1, description });

// The Plugin's Profile section. The executable and font are start-up fields, since the service is started with them in
// `setup()`; `outputDir` is a per-Task field, read as each Task is dispatched, so a Flow or Node may set its own.
const profileSchema = {
  type: "object",
  properties: {
    executablePath: absolutePath(
      "The thumbs-collage executable; left empty, the pinned release, downloaded into the Plugin's data directory on first use",
    ),
    fontFile: absolutePath("A TTF font for timestamps; left empty, the bundled DejaVu Sans"),
    outputDir: absolutePath(
      "Where thumbnails, frame folders and scene folders go when a Task names no output; left empty, the Plugin's own folders in its data directory",
    ),
  },
  additionalProperties: false,
};

const seconds = (description: string) => ({ type: "number", minimum: 0, description });
const count = (description: string) => ({ type: "integer", minimum: 1, description });
const pixels = (description: string) => ({ type: "integer", minimum: 0, description });
const fraction = (description: string) => ({ type: "number", minimum: 0, maximum: 1, description });
const channel = { type: "integer", minimum: 0, maximum: 255 };

const settingsSchema = {
  type: "object",
  properties: {
    output: absolutePath(
      "A .jpg file to write, or a folder to name one in; left empty, the Profile's outputDir or the Plugin's thumbnails folder",
    ),
    overwrite: {
      type: "boolean",
      description:
        "Make the thumbnail again even if this video and these options made one in the folder before",
    },
    selection: {
      type: "object",
      required: ["mode"],
      description: "Which frames: `uniform` takes `frames` evenly spaced, `timestamps` the ones listed",
      properties: {
        mode: { enum: ["uniform", "timestamps"] },
        frames: count("uniform: how many frames"),
        startOffset: seconds("uniform: seconds to leave out at the start"),
        endOffset: seconds("uniform: seconds to leave out at the end"),
        timestamps: { type: "array", items: seconds("a timestamp"), description: "timestamps: in seconds" },
      },
      additionalProperties: false,
    },
    collage: {
      type: "object",
      required: ["mode"],
      description:
        "How the frames are laid out: `grid` in rows and columns, `advanced` each where a piece says",
      properties: {
        mode: { enum: ["grid", "advanced"] },
        rows: count("grid: rows"),
        cols: count("grid: columns"),
        pieces: {
          type: "array",
          description: "advanced: where each frame goes, as fractions of the collage from 0 to 1",
          items: {
            type: "object",
            required: ["x", "y", "w", "h"],
            properties: {
              x: fraction("left"),
              y: fraction("top"),
              w: fraction("width"),
              h: fraction("height"),
            },
            additionalProperties: false,
          },
        },
        spacing: pixels("pixels between frames"),
        margin: pixels("pixels around the frames"),
        width: count("the collage's width in pixels; left empty, from the height or the video"),
        height: count("the collage's height in pixels; left empty, from the width and the video's shape"),
        background: {
          type: "object",
          required: ["r", "g", "b"],
          description: "the colour behind the frames (opaque black unless set)",
          properties: { r: channel, g: channel, b: channel, a: channel },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    fit: {
      enum: ["cover", "contain", "stretch"],
      description: "How a frame fills its place: cover crops, contain letterboxes, stretch distorts",
    },
    renderTimestamps: { type: "boolean", description: "Draw each frame's timestamp on it" },
    skipBlankFrames: { type: "boolean", description: "Step past black or solid frames (on unless set off)" },
    forceFallback: {
      enum: [0, 1, 2],
      description:
        "Force a decoding method: 0 seeks, 1 keyframes only, 2 decodes everything (slow, for damaged videos)",
    },
    thumbWidth: count("A width hint for decoding frames"),
    thumbHeight: count("A height hint for decoding frames"),
  },
  additionalProperties: false,
};

// Made-up paths for the schemas' examples, which the app's editor shows beside each Node's fields.
const EXAMPLE_FOLDER = "D:/Videos";
const EXAMPLE_VIDEO = `${EXAMPLE_FOLDER}/holiday.mp4`;
const EXAMPLE_FINGERPRINT = "fp1:0fa350dd73b368e5e2a391644eff4afc";

// Fields it doesn't list are left alone, so a ListFolder entry or an IsVideo result fits as it is.
const inputSchema = {
  type: "object",
  description:
    "The video at `path`, and any of the Node's settings below: a setting the Node has wins over the same field here",
  required: ["path"],
  properties: {
    path: absolutePath("The video, an absolute path"),
    ...settingsSchema.properties,
  },
  examples: [{ path: EXAMPLE_VIDEO }],
};

// The video file's fp1 (thumbs-collage 0.2.0 on): not required, since output an older service made has none.
const fingerprint = {
  type: "string",
  description:
    "the video file's fp1 fingerprint, a stable identity across renames and moves; absent for output made by thumbs-collage before 0.2.0",
};

const outputSchema = {
  type: "object",
  required: ["path", "video", "duration", "width", "height", "frames", "reused"],
  properties: {
    path: { type: "string", description: "the thumbnail's absolute path" },
    video: { type: "string", description: "the video's absolute path" },
    duration: { type: "number", description: "the video's length in seconds" },
    width: { type: "integer", description: "the thumbnail's width in pixels" },
    height: { type: "integer", description: "the thumbnail's height in pixels" },
    frames: {
      type: "array",
      description: "each frame's timestamp in seconds, as asked for and as used after skipping blank frames",
      items: {
        type: "object",
        required: ["requested", "actual"],
        properties: { requested: { type: "number" }, actual: { type: "number" } },
      },
    },
    reused: { type: "boolean", description: "true when an earlier Task had made it already" },
    fingerprint,
  },
  examples: [
    {
      path: `${EXAMPLE_FOLDER}/thumbnails/holiday.3f9a1c2e7b40.jpg`,
      video: EXAMPLE_VIDEO,
      duration: 754.2,
      width: 640,
      height: 360,
      frames: [{ requested: 377.1, actual: 377.1 }],
      reused: false,
      fingerprint: EXAMPLE_FINGERPRINT,
    },
  ],
};

// `ExtractFrames` and `DetectScenes` write a folder each, holding the images and a manifest.
const folderSettings = {
  output: absolutePath(
    "A folder to make the job's folder in; left empty, the Profile's outputDir or the Plugin's own folder",
  ),
  overwrite: {
    type: "boolean",
    description: "Run the job again even if this video and these options made a folder there before",
  },
  lists: {
    enum: ["file", "result"],
    description:
      "file (the default): the lists stay in the folder's manifest, for fyflow.fs ReadFile; result: also in the result, with absolute paths, for a map right after",
  },
};

const imageSettings = {
  width: count("Each image's width in pixels; left empty, 640 unless a height is set"),
  height: count("Each image's height in pixels; left empty, from the width and the video's shape"),
  fit: {
    enum: ["contain", "cover", "stretch"],
    description:
      "With both width and height: contain (the default) fits inside, cover crops, stretch distorts",
  },
  format: { enum: ["jpeg", "png"], description: "jpeg (the default) or png" },
  quality: { type: "integer", minimum: 1, maximum: 100, description: "JPEG quality; left empty, 80" },
};

const framesSettings = {
  type: "object",
  properties: {
    ...folderSettings,
    selection: {
      ...settingsSchema.properties.selection,
      description:
        "Which frames: `uniform` takes `frames` evenly spaced, `timestamps` the ones listed; left empty, 8 evenly spaced",
    },
    ...imageSettings,
    skipBlankFrames: settingsSchema.properties.skipBlankFrames,
    forceFallback: settingsSchema.properties.forceFallback,
  },
  additionalProperties: false,
};

const framesInput = {
  type: "object",
  description:
    "The video at `path`, and any of the Node's settings below: a setting the Node has wins over the same field here",
  required: ["path"],
  properties: { path: absolutePath("The video, an absolute path"), ...framesSettings.properties },
  examples: [{ path: EXAMPLE_VIDEO }],
};

const folderResult = {
  folder: { type: "string", description: "the job's folder, an absolute path" },
  manifest: {
    type: "string",
    description: "its manifest, an absolute path: read it with fyflow.fs ReadFile",
  },
  video: { type: "string", description: "the video's absolute path" },
  duration: { type: "number", description: "the video's length in seconds" },
  reused: { type: "boolean", description: "true when an earlier Task had made the folder already" },
  fingerprint,
};

const EXAMPLE_FRAMES_FOLDER = `${EXAMPLE_FOLDER}/frames/holiday.3f9a1c2e7b40`;

const framesOutput = {
  type: "object",
  required: ["folder", "manifest", "count", "video", "duration", "reused"],
  properties: {
    ...folderResult,
    count: {
      type: "integer",
      description:
        "how many frames were extracted: a map over no frames never reaches its join, so route around it on 0",
    },
    frames: {
      type: "array",
      description: "with lists: result, each frame extracted, for a map over `frames`",
      items: {
        type: "object",
        required: ["path", "index", "requested", "actual"],
        properties: {
          path: { type: "string", description: "the image's absolute path" },
          index: { type: "integer", description: "its place in the selection" },
          requested: { type: "number", description: "the timestamp asked for, in seconds" },
          actual: { type: "number", description: "the one used, after skipping blank frames" },
        },
      },
    },
    missing: {
      type: "array",
      items: { type: "integer" },
      description: "with lists: result, the places in the selection of frames that could not be decoded",
    },
  },
  examples: [
    {
      folder: EXAMPLE_FRAMES_FOLDER,
      manifest: `${EXAMPLE_FRAMES_FOLDER}/frames.json`,
      count: 2,
      video: EXAMPLE_VIDEO,
      duration: 754.2,
      reused: false,
      fingerprint: EXAMPLE_FINGERPRINT,
      frames: [
        { path: `${EXAMPLE_FRAMES_FOLDER}/frame_000.jpg`, index: 0, requested: 251.4, actual: 251.4 },
        { path: `${EXAMPLE_FRAMES_FOLDER}/frame_001.jpg`, index: 1, requested: 502.8, actual: 502.8 },
      ],
      missing: [],
    },
  ],
};

const scenesSettings = {
  type: "object",
  properties: {
    ...folderSettings,
    hint: {
      enum: ["anime", "cg", "real"],
      description:
        "What kind of video this is, picking the detector's defaults for it: anime, cg (3D animation) or real (live action); explicit settings win",
    },
    detector: {
      enum: ["content", "scdet", "keyframes"],
      description:
        "content (the default) and scdet decode the whole video; keyframes reads only packet flags, fast but only as good as the encoder's keyframes",
    },
    threshold: {
      type: "number",
      minimum: 0,
      description: "The score at which a cut fires; left empty, the detector's",
    },
    minSceneLen: seconds("The shortest scene in seconds; left empty, 0.6"),
    frames: {
      type: "object",
      description:
        "Frames to pick from each scene in the same pass; left empty, only the scenes are detected",
      properties: {
        every: seconds("Seconds per frame; left empty, 2"),
        minPerScene: {
          type: "integer",
          minimum: 0,
          description: "At least this many per scene; left empty, 1",
        },
        maxPerScene: count("At most this many per scene; left empty, 3"),
        margin: seconds("Seconds left out at both ends of a scene; left empty, 0.25"),
        maxFrames: count("At most this many frames in all"),
        ...imageSettings,
      },
      additionalProperties: false,
    },
    skipBlankFrames: {
      type: "boolean",
      description: "With frames: pick the nearest frame that is not blank instead (on unless set off)",
    },
    advanced: {
      type: "object",
      description: "Tuning the detector: the service refuses a field the chosen detector does not use",
      properties: {
        adaptive: {
          type: ["object", "null"],
          description:
            "content and scdet: a cut must also stand out from its neighbours; null turns off the layer a hint adds",
          properties: {
            ratio: { type: "number", minimum: 0, description: "left empty, 3" },
            window: { type: "integer", minimum: 1, description: "frames on each side; left empty, 2" },
            minScore: { type: "number", minimum: 0, description: "left empty, content 15, scdet 4" },
          },
          additionalProperties: false,
        },
        flashFilter: {
          enum: ["merge", "suppress", "off"],
          description:
            "How minSceneLen is kept: merge (the default) a burst of cuts into one, or suppress the later ones",
        },
        weights: {
          type: "object",
          description: "content: how much hue, saturation and luminance count; left empty, 1 each",
          properties: {
            hue: { type: "number", minimum: 0 },
            sat: { type: "number", minimum: 0 },
            lum: { type: "number", minimum: 0 },
          },
          additionalProperties: false,
        },
        skipNonref: {
          type: "boolean",
          description:
            "content and scdet: decode only the frames others refer to, 1.3 to 2 times faster and slightly less precise",
        },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

const scenesInput = {
  type: "object",
  description:
    "The video at `path`, and any of the Node's settings below: a setting the Node has wins over the same field here",
  required: ["path"],
  properties: { path: absolutePath("The video, an absolute path"), ...scenesSettings.properties },
  examples: [{ path: EXAMPLE_VIDEO }],
};

const EXAMPLE_SCENES_FOLDER = `${EXAMPLE_FOLDER}/scenes/holiday.8c41d07e93a2`;

const scenesOutput = {
  type: "object",
  required: ["folder", "manifest", "count", "frameCount", "video", "duration", "detector", "reused"],
  properties: {
    ...folderResult,
    count: {
      type: "integer",
      description: "how many scenes: a map over none never reaches its join, so route around it on 0",
    },
    frameCount: { type: "integer", description: "how many frames were picked, 0 without frames" },
    detector: { type: "string", description: "the detector used" },
    scenes: {
      type: "array",
      description: "with lists: result, each scene, its times in seconds, end exclusive",
      items: {
        type: "object",
        required: ["index", "start", "end", "mid"],
        properties: {
          index: { type: "integer" },
          start: { type: "number" },
          end: { type: "number" },
          mid: {
            type: "number",
            description: "its middle, as a timestamp for VideoThumbnail or ExtractFrames",
          },
        },
      },
    },
    frames: {
      type: "array",
      description: "with lists: result, each frame picked, for a map over `frames`",
      items: {
        type: "object",
        required: ["path", "index", "scene", "target", "timestamp"],
        properties: {
          path: { type: "string", description: "the image's absolute path" },
          index: { type: "integer" },
          scene: { type: "integer", description: "the scene it is from" },
          target: { type: "number", description: "where in the scene it was meant to be, in seconds" },
          timestamp: { type: "number", description: "the frame's own time, in seconds" },
        },
      },
    },
  },
  examples: [
    {
      folder: EXAMPLE_SCENES_FOLDER,
      manifest: `${EXAMPLE_SCENES_FOLDER}/scenes.json`,
      count: 2,
      frameCount: 2,
      video: EXAMPLE_VIDEO,
      duration: 14.5,
      detector: "content",
      reused: false,
      fingerprint: EXAMPLE_FINGERPRINT,
      scenes: [
        { index: 0, start: 0, end: 8.5, mid: 4.25 },
        { index: 1, start: 8.5, end: 14.5, mid: 11.5 },
      ],
      frames: [
        {
          path: `${EXAMPLE_SCENES_FOLDER}/frame_0000.jpg`,
          index: 0,
          scene: 0,
          target: 4.25,
          timestamp: 4.24,
        },
        {
          path: `${EXAMPLE_SCENES_FOLDER}/frame_0001.jpg`,
          index: 1,
          scene: 1,
          target: 11.5,
          timestamp: 11.51,
        },
      ],
    },
  ],
};

const keyPath = (description: string) => ({ type: "string", minLength: 1, description });

/** What `VideoFiles` and `IsVideo` take as a video. */
const videoTest = {
  extensions: {
    type: "array",
    minItems: 1,
    items: { type: "string", minLength: 1 },
    description: `The extensions a video may have; left empty, ${VIDEO_EXTENSIONS.join(", ")}`,
  },
  checkContent: {
    type: "boolean",
    description:
      "Also read each file's first bytes, and take it as a video only if they are a video container's (on unless set off)",
  },
};

/** A `ListFolder` entry, for the examples. */
const entryOf = (name: string, size: number) => ({
  name,
  path: `${EXAMPLE_FOLDER}/${name}`,
  relativePath: name,
  kind: "file",
  size,
  modifiedAt: "2026-06-14T18:32:05.000Z",
});
const EXAMPLE_ENTRIES = [entryOf("holiday.mp4", 734_003_200), entryOf("notes.txt", 812)];

// Where the list and the paths are is the Node's to say (`list`, `pathKey`), so this describes the defaults and
// requires nothing; an array is the input that is the list itself (`list: "."`).
const videoFilesInput = {
  type: ["object", "array"],
  description:
    "A list of files, at `entries` unless the Node's `list` says where, so `ListFolder`'s result fits as it is. Each item is an absolute path, or an object with its path at `path` (or the Node's `pathKey`)",
  properties: {
    entries: {
      type: "array",
      description: "the files: absolute paths, or objects such as `ListFolder`'s entries",
      items: {
        type: ["string", "object"],
        properties: {
          path: { type: "string", description: "the file's absolute path" },
          kind: { type: "string", description: "anything but `file` is left out" },
        },
      },
    },
  },
  examples: [{ path: EXAMPLE_FOLDER, entries: EXAMPLE_ENTRIES }],
};

const videoFilesSettings = {
  type: "object",
  properties: {
    list: keyPath(
      "Where the list is in the Task input, a key path such as `entries` or `listing.files`, or `.` for the input itself; left empty, `entries`",
    ),
    pathKey: keyPath(
      "Where the path is in each item that is not a path itself, such as `path` or `file.path`; left empty, `path`",
    ),
    ...videoTest,
  },
  additionalProperties: false,
};

const isVideoSettings = {
  type: "object",
  properties: {
    pathKey: keyPath(
      "Where the path is in the Task input when it is not a path itself, such as `path` or `file.path`; left empty, `path`",
    ),
    ...videoTest,
  },
  additionalProperties: false,
};

// A path, or an object with one at `path` (or the Node's `pathKey`): nothing is required, as `pathKey` may move it.
const isVideoInput = {
  type: ["string", "object"],
  description:
    "The file: an absolute path, or an object with its path at `path` (or the Node's `pathKey`), such as a `ListFolder` entry in a map",
  properties: { path: { type: "string", description: "the file's absolute path" } },
  examples: [EXAMPLE_ENTRIES[0]],
};

const isVideoOutput = {
  type: "object",
  required: ["path", "video"],
  properties: {
    path: { type: "string", description: "the file's path" },
    video: { type: "boolean", description: "whether it is a video: route on it with `outcome.result.video`" },
    container: {
      type: "string",
      description: "the container its first bytes say it is, when they were read",
    },
    reason: { type: "string", description: "why it is not a video" },
  },
  examples: [
    { path: EXAMPLE_VIDEO, video: true, container: "mp4" },
    { path: `${EXAMPLE_FOLDER}/notes.txt`, video: false, reason: "not a video extension" },
  ],
};

const videoFilesOutput = {
  type: "object",
  required: ["count", "entries", "skipped"],
  properties: {
    count: {
      type: "integer",
      description:
        "how many videos: a map over no entries never reaches its join and the Run is stuck, so route around it on 0",
    },
    entries: {
      type: "array",
      description: "the videos, each as it came (a path as `{ path }`), for a map over `entries`",
      items: { type: "object", required: ["path"], properties: { path: { type: "string" } } },
    },
    skipped: {
      type: "array",
      description: "the rest, and why each was left out",
      items: {
        type: "object",
        required: ["path", "reason"],
        properties: { path: { type: "string" }, reason: { type: "string" } },
      },
    },
  },
  examples: [
    {
      count: 1,
      entries: [EXAMPLE_ENTRIES[0]],
      skipped: [{ path: `${EXAMPLE_FOLDER}/notes.txt`, reason: "not a video extension" }],
    },
  ],
};

const thumbInfoSettings = {
  type: "object",
  properties: {
    pathKey: keyPath(
      "Where the image's path is in the Task input when it is not a path itself, such as `path` or `file.path`; left empty, `path`",
    ),
  },
  additionalProperties: false,
};

const thumbInfoInput = {
  type: ["string", "object"],
  description:
    "The image: an absolute path, or an object with its path at `path` (or the Node's `pathKey`), such as a `VideoThumbnail` result or a frame of `ExtractFrames` in a map",
  properties: { path: { type: "string", description: "the image's absolute path" } },
  examples: [`${EXAMPLE_FRAMES_FOLDER}/frame_001.jpg`],
};

const thumbInfoOutput = {
  type: "object",
  required: ["path", "found"],
  properties: {
    path: { type: "string", description: "the image's path" },
    found: {
      type: "boolean",
      description: "whether it has the service's metadata: route on it with `outcome.result.found`",
    },
    metadata: {
      type: "object",
      description:
        "the JSON the service wrote into the JPEG's comment, as it wrote it (snake_case): a thumbnail's `video`, `fingerprint`, `duration`, `size` and `frames`; a frame's `video`, `fingerprint`, `duration`, `index` and its timestamps (`timestamp_requested` and `timestamp_actual`, or `scene`, `target` and `timestamp` for a scene's frame)",
    },
    reason: { type: "string", description: "why it has none" },
  },
  examples: [
    {
      path: `${EXAMPLE_FRAMES_FOLDER}/frame_001.jpg`,
      found: true,
      metadata: {
        video: EXAMPLE_VIDEO,
        fingerprint: EXAMPLE_FINGERPRINT,
        duration: 754.2,
        index: 1,
        timestamp_requested: 502.8,
        timestamp_actual: 502.8,
      },
    },
    {
      path: `${EXAMPLE_FOLDER}/cover.png`,
      found: false,
      reason: "a PNG: the service writes no metadata into PNGs",
    },
  ],
};

export default definePlugin({
  id: "fyflow-ext.video-thumbnail",
  version: "0.5.0",
  // The service is downloaded into it on first use (./release.ts), and thumbnails go into it unless a Task or its
  // Profile says where (./data.ts); the Plugin's Data dialog lists both, for a person to delete.
  dataDir: true,
  data: dataOf,
  status,
  // Every path a Flow names is checked against the Allowed roots a person sets on the Profiles page.
  roots: true,
  base: import.meta.url,
  profile: {
    schema: profileSchema,
    startup: ["executablePath", "fontFile"],
  },
  workers: {
    thumbnail: { url: "./thumbnail.worker.ts", settingsSchema, inputSchema, outputSchema },
    frames: {
      url: "./frames.worker.ts",
      settingsSchema: framesSettings,
      inputSchema: framesInput,
      outputSchema: framesOutput,
    },
    scenes: {
      url: "./scenes.worker.ts",
      settingsSchema: scenesSettings,
      inputSchema: scenesInput,
      outputSchema: scenesOutput,
    },
    videoFiles: {
      url: "./video-files.worker.ts",
      settingsSchema: videoFilesSettings,
      inputSchema: videoFilesInput,
      outputSchema: videoFilesOutput,
    },
    isVideo: {
      url: "./is-video.worker.ts",
      settingsSchema: isVideoSettings,
      inputSchema: isVideoInput,
      outputSchema: isVideoOutput,
    },
    thumbInfo: {
      url: "./thumb-info.worker.ts",
      settingsSchema: thumbInfoSettings,
      inputSchema: thumbInfoInput,
      outputSchema: thumbInfoOutput,
    },
  },
  nodeTypes: {
    VideoThumbnail: {
      worker: "thumbnail",
      // The decoding is in the service's process: one instance (and so one service) per Profile, on the Host's
      // thread, sending it up to four Tasks at once, and stopping it after 30 s with none.
      inline: true,
      pool: { maxThreads: 1, maxConcurrentTasks: 4, idleTimeout: 30_000 },
      profile: ["executablePath", "fontFile", "outputDir"],
      // The service makes each thumbnail on one thread (its FFmpeg decoders keep their default of one), so a Task
      // keeps one processor busy. It reads the video with a few seeks per frame, or, when it falls back for a damaged
      // one, reads nearly all of it once or twice: so it shares the Host's disk budget too.
      groups: [CPU_GROUP, DISK_GROUP],
      icon: "image",
      description: "Makes a JPEG thumbnail or contact sheet of a video's frames.",
    },
    ExtractFrames: {
      worker: "frames",
      // As VideoThumbnail: the decoding is in the service's process, which the three service Node Types share.
      inline: true,
      pool: { maxThreads: 1, maxConcurrentTasks: 4, idleTimeout: 30_000 },
      profile: ["executablePath", "fontFile", "outputDir"],
      groups: [CPU_GROUP, DISK_GROUP],
      icon: "camera",
      description: "Extracts frames of a video as separate images.",
    },
    DetectScenes: {
      worker: "scenes",
      // As ExtractFrames, but each Task decodes the whole video (unless the detector is keyframes): two at once.
      inline: true,
      pool: { maxThreads: 1, maxConcurrentTasks: 2, idleTimeout: 30_000 },
      profile: ["executablePath", "fontFile", "outputDir"],
      groups: [CPU_GROUP, DISK_GROUP],
      icon: "play",
      description: "Finds a video's scene cuts, and frames from each scene.",
    },
    VideoFiles: {
      worker: "videoFiles",
      // Reads at most a few hundred bytes of each file, and decodes nothing: on the Host's thread, within the disk
      // budget the file system Node Types share.
      inline: true,
      groups: [DISK_GROUP],
      icon: "filter",
      description: "Keeps the videos of a folder listing or a list of paths, by extension and by content.",
    },
    IsVideo: {
      worker: "isVideo",
      // One read of a few hundred bytes: too little to wait for a disk slot behind copies, even once per item of a map.
      inline: true,
      icon: "filter",
      description: "Says whether one file is a video, for its Edges to route on.",
    },
    GetThumbInfo: {
      worker: "thumbInfo",
      // Reads the first few hundred KiB of one image, as IsVideo reads a file's first bytes: inline, in no group.
      inline: true,
      icon: "info",
      description:
        "Reads the metadata the thumbnail service wrote into a thumbnail or frame: the video, its fingerprint, the timestamps.",
    },
  },
});
