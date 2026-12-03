"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { createNostrConnectURI } from "nostr-tools/nip46";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { useIdentityStore } from "@/lib/stores/identity";
import BackLink from "@/components/login/BackLink";

function formatNip46Error(e: unknown): string {
  if (typeof AggregateError !== "undefined" && e instanceof AggregateError && e.errors?.length) {
    return e.errors.map((err) => (err instanceof Error ? err.message : String(err))).join("; ");
  }
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return "";
}

const NIP46_RELAYS = [
  "wss://relay.ditto.pub",
  "wss://relay.primal.net",
  "wss://nostr.wine",
  "wss://relay.damus.io",
];

export default function Nip46Page() {
  const router = useRouter();
  const [uri, setUri] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectUri, setConnectUri] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [qrStatus, setQrStatus] = useState<"listening" | "closed">("listening");
  const [qrNonce, setQrNonce] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const connectNip46 = useIdentityStore((s) => s.connectNip46);

  const refreshQr = useCallback(() => {
    setQrNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    abortRef.current = controller;

    const sk = generateSecretKey();
    const clientPubkey = getPublicKey(sk);
    const secret = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const generatedUri = createNostrConnectURI({
      clientPubkey,
      relays: NIP46_RELAYS,
      secret,
      name: "Post",
    });
    setConnectUri(generatedUri);
    setQrStatus("listening");

    QRCode.toDataURL(generatedUri, {
      width: 216,
      margin: 1,
      color: { dark: "#0B0E14", light: "#FFFFFF" },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setError("Failed to generate QR code");
      });

    const timer = setTimeout(() => {
      connectNip46(generatedUri, sk, controller.signal)
        .then(() => {
          if (active) router.push("/mail/inbox");
        })
        .catch((e) => {
          if (!active || controller.signal.aborted) return;
          const msg = formatNip46Error(e);
          if (msg.includes("subscription closed before connection was established")) {
            setQrStatus("closed");
            return;
          }
          setError(msg || "Remote signer connection failed");
        });
    }, 150);

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [connectNip46, router, qrNonce]);

  const handleConnect = async () => {
    if (!uri.trim()) return;
    abortRef.current?.abort();
    setConnecting(true);
    setError(null);
    try {
      await connectNip46(uri.trim());
      router.push("/mail/inbox");
    } catch (e) {
      setError(formatNip46Error(e) || "Connection failed");
    } finally {
      setConnecting(false);
    }
  };

  const handleCopyUri = async () => {
    if (!connectUri) return;
    try {
      await navigator.clipboard.writeText(connectUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };

  return (
    <div className="pt-[80px] md:pt-[120px] px-6 md:pl-[48px] pb-12">
      <BackLink href="/login" />

      <h1 className="text-[28px] font-semibold text-text-primary mt-8">Connect remote signer</h1>
      <p className="text-[13px] text-text-secondary mt-1">
        Pair this app with a NIP-46 bunker or signing app.
      </p>

      <label className="block text-[11px] font-medium text-text-secondary mt-[38px]">
        Connection URI
      </label>
      <input
        type="text"
        value={uri}
        onChange={(e) => setUri(e.target.value)}
        placeholder="bunker:// or nostrconnect://"
        className="mt-2 w-full max-w-[624px] h-[52px] rounded-[12px] bg-sidebar border border-border px-5 text-[12px] text-text-tertiary outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        onKeyDown={(e) => e.key === "Enter" && handleConnect()}
      />

      {error && (
        <p className="text-[11px] text-danger mt-3">{error}</p>
      )}

      <button
        onClick={handleConnect}
        disabled={!uri.trim() || connecting}
        className="mt-3 w-full max-w-[624px] h-[50px] rounded-[13px] bg-brand text-white text-[13px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed hover:brightness-110 transition-all"
      >
        {connecting ? "Connecting..." : "Connect remote signer"}
      </button>

      <p className="text-[11px] text-text-tertiary text-center mt-6 w-full max-w-[624px]">
        or scan from your signer app
      </p>

      <div className="mt-4 w-full max-w-[624px] flex flex-col items-center">
        <div className="w-[252px] h-[252px] rounded-[18px] bg-sidebar border border-border flex items-center justify-center">
          <div className="w-[216px] h-[216px] rounded-[10px] bg-white flex items-center justify-center overflow-hidden p-1">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt="NIP-46 Nostr Connect QR code" className="w-full h-full object-contain" />
            ) : (
              <span className="text-[12px] text-text-tertiary">Generating QR…</span>
            )}
          </div>
        </div>
        {connectUri && (
          <div className="mt-3 flex items-center gap-4">
            <button
              type="button"
              onClick={handleCopyUri}
              className="text-[11px] font-medium text-brand-light hover:brightness-110 cursor-pointer"
            >
              {copied ? "Copied nostrconnect:// URI" : "Copy nostrconnect:// URI"}
            </button>
            <button
              type="button"
              onClick={refreshQr}
              className="text-[11px] font-medium text-text-secondary hover:text-text-near-white cursor-pointer"
            >
              {qrStatus === "closed" ? "Listener closed · Refresh QR" : "Listening…"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
