import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import GetThumbInfo, { type Settings } from "../thumb-info.worker.ts";
import { ROOTS } from "./roots.ts";

const context = () => ({ signal: new AbortController().signal, sendProgress: () => {} });
const read = (input: unknown, settings: Settings = {}, roots = ROOTS) =>
  new GetThumbInfo().run({ settings: { ...settings, profile: {}, roots }, input }, context());

/** A JPEG as the service writes one: SOI, a JFIF APP0 segment, the COM segment, then the image data. */
const jpeg = (comment: string | undefined, data = 16) => {
  const com = (() => {
    if (comment === undefined) return Buffer.alloc(0);
    const text = Buffer.from(comment);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(text.length + 2);
    return Buffer.concat([Buffer.from([0xff, 0xfe]), length, text]);
  })();
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]),
    com,
    Buffer.from([0xff, 0xda, 0x00, 0x02]),
    Buffer.alloc(data, 0x55),
  ]);
};

const FRAME = {
  video: "D:/Videos/holiday.mp4",
  fingerprint: "fp1:0fa350dd73b368e5e2a391644eff4afc",
  duration: 754.2,
  index: 1,
  timestamp_requested: 502.8,
  timestamp_actual: 502.8,
};

describe("GetThumbInfo", () => {
  let dir: string;
  const at = (name: string) => join(dir, name);

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "thumb-info-test-"));
    await writeFile(at("frame_001.jpg"), jpeg(JSON.stringify(FRAME)));
    // Bigger than what is read: the metadata is in the first bytes, so the rest is never needed.
    await writeFile(at("big.jpg"), jpeg(JSON.stringify(FRAME), 1024 * 1024));
    await writeFile(at("plain.jpg"), jpeg(undefined));
    await writeFile(at("comment.jpg"), jpeg("made with a camera"));
    await writeFile(at("cover.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    await writeFile(at("notes.txt"), "not an image");
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads the service's JSON from a JPEG's comment, as it wrote it", async () => {
    expect(await read(at("frame_001.jpg"))).toEqual({
      path: at("frame_001.jpg"),
      found: true,
      metadata: FRAME,
    });
    expect(await read(at("big.jpg"))).toMatchObject({ found: true, metadata: FRAME });
  });

  it("takes the path at `path`, or at `pathKey`, so an ExtractFrames frame or a VideoThumbnail result fits", async () => {
    const frame = { path: at("frame_001.jpg"), index: 1, requested: 502.8, actual: 502.8 };
    expect(await read(frame)).toMatchObject({ path: at("frame_001.jpg"), found: true });
    expect(await read({ file: { path: at("frame_001.jpg") } }, { pathKey: "file.path" })).toMatchObject({
      found: true,
    });
    await expect(read({ name: "frame_001.jpg" })).rejects.toThrow(/No path at `path` in the Task input/);
  });

  it("says why an image has no metadata, as a result rather than a failure", async () => {
    expect(await read(at("plain.jpg"))).toEqual({
      path: at("plain.jpg"),
      found: false,
      reason: "no metadata from the thumbnail service in its comment",
    });
    expect(await read(at("comment.jpg"))).toMatchObject({ found: false });
    expect(await read(at("cover.png"))).toMatchObject({
      found: false,
      reason: "a PNG: the service writes no metadata into PNGs",
    });
    expect(await read(at("notes.txt"))).toMatchObject({ found: false, reason: "not a JPEG" });
  });

  it("fails on an image it can't read, or one out of the Allowed roots", async () => {
    await expect(read(at("gone.jpg"))).rejects.toThrow(/Can't read ".*gone\.jpg" \(ENOENT\)/);
    await expect(read(at("frame_001.jpg"), {}, [])).rejects.toThrow();
  });
});
