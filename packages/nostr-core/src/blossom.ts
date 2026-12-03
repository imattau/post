import { nip98 } from "nostr-tools";
import { finalizeEvent } from "nostr-tools/pure";
import type { AttachmentRef } from "./types";

export interface BlossomServer {
  url: string;
}

export type BlossomSigner =
  | Uint8Array
  | ((t: { kind: number; tags: string[][]; content: string; created_at: number }) => Promise<any> | any);

function getSigner(skOrSigner: BlossomSigner) {
  if (typeof skOrSigner === "function") return skOrSigner;
  return (t: { kind: number; tags: string[][]; content: string; created_at: number }) =>
    finalizeEvent(t, skOrSigner);
}

export async function uploadBlob(
  server: BlossomServer,
  file: File,
  sk: BlossomSigner,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<AttachmentRef> {
  const authToken = await nip98.getToken(
    `${server.url}/upload`,
    "PUT",
    getSigner(sk),
    true
  );

  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${server.url}/upload`);
    xhr.setRequestHeader("Authorization", authToken);

    const onAbort = () => {
      xhr.abort();
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
      };
    }

    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const response = JSON.parse(xhr.responseText);
          resolve({
            id: response.sha256,
            fileName: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
            sha256: response.sha256,
            url: response.url || `${server.url}/${response.sha256}`,
            storedInDrive: false,
            encrypted: true,
          });
        } catch {
          reject(new Error("Upload failed"));
        }
      } else {
        reject(new Error("Upload failed"));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed"));
    xhr.send(file);
  });
}

export async function downloadBlob(
  ref: AttachmentRef,
  sk: BlossomSigner,
  serverUrl: string
): Promise<ArrayBuffer> {
  const authToken = await nip98.getToken(
    `${serverUrl}/${ref.sha256}`,
    "GET",
    getSigner(sk),
    true
  );

  const response = await fetch(`${serverUrl}/${ref.sha256}`, {
    headers: { Authorization: authToken },
  });
  if (!response.ok) throw new Error("Download failed");
  return response.arrayBuffer();
}

export async function deleteBlob(
  server: BlossomServer,
  sha256: string,
  sk: BlossomSigner
): Promise<void> {
  const authToken = await nip98.getToken(
    `${server.url}/${sha256}`,
    "DELETE",
    getSigner(sk),
    true
  );

  const response = await fetch(`${server.url}/${sha256}`, {
    method: "DELETE",
    headers: { Authorization: authToken },
  });
  if (!response.ok) throw new Error("Delete failed");
}
