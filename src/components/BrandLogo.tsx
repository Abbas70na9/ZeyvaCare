import { useEffect, useState } from "react";
import { getStoredLogo, subscribeDataChanges } from "../data/storage";

/** Returns the logo (data URL) uploaded from the Admin Panel, or "" if none. */
export function useStoreLogo(): string {
  const [logo, setLogo] = useState<string>(() => getStoredLogo());
  useEffect(() => subscribeDataChanges(() => setLogo(getStoredLogo())), []);
  return logo;
}

type Variant = "header" | "footer" | "admin" | "login";

/**
 * Shows the uploaded store logo. If no logo has been uploaded yet,
 * falls back to the "A2N-Store" text logo.
 */
export default function BrandLogo({ variant }: { variant: Variant }) {
  const logo = useStoreLogo();

  if (logo) {
    if (variant === "header") {
      return (
        <img
          src={logo}
          alt="A2N-Store logo"
          className="h-9 sm:h-11 w-auto max-w-[150px] sm:max-w-[190px] object-contain"
        />
      );
    }
    if (variant === "footer") {
      // Light chip so dark logos stay visible on the dark footer
      return (
        <span className="inline-flex self-start bg-cream rounded-xl px-3 py-2">
          <img
            src={logo}
            alt="A2N-Store logo"
            className="h-10 w-auto max-w-[180px] object-contain"
          />
        </span>
      );
    }
    if (variant === "admin") {
      return (
        <img
          src={logo}
          alt="A2N-Store logo"
          className="inline-block align-middle h-8 w-auto max-w-[130px] object-contain"
        />
      );
    }
    return (
      <img
        src={logo}
        alt="A2N-Store logo"
        className="h-14 w-auto max-w-[200px] object-contain mb-2"
      />
    );
  }

  // ---- Text fallback (no logo uploaded yet) ----
  if (variant === "header") {
    return (
      <>
        <span className="font-serif text-2xl sm:text-3xl tracking-tight text-ink">
          A2N<span className="text-blush-400">.</span>
        </span>
        <span className="text-[9px] tracking-[0.35em] uppercase text-muted mt-0.5">
          Store
        </span>
      </>
    );
  }
  if (variant === "footer") {
    return (
      <>
        <span className="font-serif text-3xl text-white">
          A2N<span className="text-blush-300">.</span>
        </span>
        <span className="text-[9px] tracking-[0.35em] uppercase text-cream/50 mt-0.5">
          Store
        </span>
      </>
    );
  }
  if (variant === "admin") {
    return (
      <span className="font-serif text-xl text-ink">
        A2N<span className="text-blush-400">.</span>
      </span>
    );
  }
  return (
    <span className="font-serif text-3xl text-ink">
      A2N<span className="text-blush-400">.</span>
    </span>
  );
}
