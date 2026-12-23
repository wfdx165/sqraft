import { describe, expect, it } from "vitest";
import {
  clipboardFileBufferText,
  clipboardImagePaths,
  isClipboardFileUrlFormat,
} from "./clipboard-file";

function utf16le(text: string): Buffer {
  const bytes = Buffer.alloc((text.length + 1) * 2);
  bytes.write(text, 0, "utf16le");
  return bytes;
}

function dropFiles(paths: string[]): Buffer {
  const header = Buffer.alloc(20);
  header.writeUInt32LE(20, 0);
  header.writeUInt32LE(1, 16); // fWide
  return Buffer.concat([header, utf16le(paths.join("\0") + "\0")]);
}

describe("clipboard image file formats", () => {
  it("recognizes macOS furl and Finder file-list formats", () => {
    expect(isClipboardFileUrlFormat("furl")).toBe(true);
    expect(isClipboardFileUrlFormat("public.file-url")).toBe(true);
    expect(isClipboardFileUrlFormat("NSFilenamesPboardType")).toBe(true);
    expect(isClipboardFileUrlFormat("text/plain")).toBe(false);
  });

  it("recognizes Windows Explorer file formats", () => {
    expect(isClipboardFileUrlFormat("FileNameW")).toBe(true);
    expect(isClipboardFileUrlFormat("FileName")).toBe(true);
    expect(isClipboardFileUrlFormat("CF_HDROP")).toBe(true);
  });

  it("extracts a Finder file URL", () => {
    expect(clipboardImagePaths("file:///Users/me/My%20Image.png")).toEqual([
      "/Users/me/My Image.png",
    ]);
  });

  it("extracts image paths from an XML plist file list", () => {
    expect(
      clipboardImagePaths(
        '<?xml version="1.0"?><plist><array><string>/Users/me/a.png</string><string>/Users/me/b.jpg</string></array></plist>',
      ),
    ).toEqual(["/Users/me/a.png", "/Users/me/b.jpg"]);
  });

  it("extracts Windows drive and UNC image paths", () => {
    expect(clipboardImagePaths("C:\\Users\\me\\a.png\r\nD:\\设计\\b.JPG")).toEqual([
      "C:\\Users\\me\\a.png",
      "D:\\设计\\b.JPG",
    ]);
    expect(clipboardImagePaths("\\\\server\\share\\c.webp")).toEqual([
      "\\\\server\\share\\c.webp",
    ]);
  });

  it("decodes Windows FileNameW UTF-16LE paths", () => {
    const [text] = clipboardFileBufferText("FileNameW", utf16le("C:\\Users\\me\\a.png\0"));
    expect(clipboardImagePaths(text)).toEqual(["C:\\Users\\me\\a.png"]);
  });

  it("decodes Windows CF_HDROP file lists", () => {
    const [text] = clipboardFileBufferText(
      "CF_HDROP",
      dropFiles(["C:\\Users\\me\\a.png", "C:\\Users\\me\\b.jpg"]),
    );
    expect(clipboardImagePaths(text)).toEqual([
      "C:\\Users\\me\\a.png",
      "C:\\Users\\me\\b.jpg",
    ]);
  });

  it("ignores non-image paths and relative paths", () => {
    expect(clipboardImagePaths("/Users/me/document.pdf\nrelative/image.png")).toEqual([]);
  });
});
