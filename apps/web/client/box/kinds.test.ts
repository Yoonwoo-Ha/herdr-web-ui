import { expect, it } from "bun:test";
import { File, FileCode, FileCog, FileImage, FileKey, FileLock, FileTerminal, FileText } from "lucide-react";
import { signOfFile } from "./kinds.tsx";

it("tells a file by its name first and by its ending then", () => {
  expect(["a.TS", "README", "readme.md", "package-lock.json", "yarn.lock", "Dockerfile", "dev.dockerfile", ".env.local", ".gitignore", ".bashrc", "id.pub", "logo.svg", "notes.", "LOCALLY", ".ts", "사과.md"].map(signOfFile)).toEqual([
    FileCode, FileText, FileText, FileLock, FileLock, FileCog, FileCog, FileCog, FileCog, FileTerminal, FileKey, FileImage, File, File, File, FileText,
  ]);
});
