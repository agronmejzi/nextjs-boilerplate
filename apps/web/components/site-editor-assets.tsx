"use client";

import { useEffect, useState } from "react";
import { blobUrl } from "@/lib/api";

/** Object URLs for the school's own (possibly unpublished) images, for the editor and preview. */
export function useAssetUrls(ids: string[]) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = [...new Set(ids)].sort().join(",");
  useEffect(() => {
    let live = true;
    const missing = key.split(",").filter((id) => id && !urls[id]);
    Promise.all(missing.map(async (id) => [id, await blobUrl(`/v1/site/assets/${id}`).catch(() => "")] as const)).then((pairs) => {
      if (live && pairs.length) setUrls((u) => ({ ...u, ...Object.fromEntries(pairs) }));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return (id: string) => urls[id] ?? "";
}

export async function fileToAsset(file: File): Promise<{ mime: string; dataBase64: string }> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { mime: file.type, dataBase64: btoa(bin) };
}
