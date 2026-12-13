import { DEFAULT_PRODUCTS, DEFAULT_BUNDLES, DEFAULT_FAQS, DEFAULT_REVIEWS } from "./initialData";
import type { Product, ProductImage, Bundle, FAQItem, ReviewItem, SocialLinks } from "../types/store";
import { getSupabase, isSupabaseConfigured } from "../lib/supabase";

const KEYS = {
  PRODUCTS: "zeyva_products",
  BUNDLES: "zeyva_bundles",
  BUNDLES_VISIBLE: "zeyva_bundles_visible",
  BUNDLES_VISIBLE_TS: "zeyva_bundles_visible_ts",
  FAQS: "zeyva_faqs",
  REVIEWS: "zeyva_reviews",
  MY_SUBMITTED_REVIEWS: "zeyva_my_submitted_reviews",
  SOCIAL_LINKS: "zeyva_social_links",
  SOCIAL_LINKS_TS: "zeyva_social_links_ts",
  LOGO: "a2n_store_logo",
  PRODUCTS_TS: "a2n_products_ts",
  BUNDLES_TS: "a2n_bundles_ts",
  LOGO_TS: "a2n_store_logo_ts",
  AUTH: "zeyva_admin_session",
};

/** Read a locally-recorded "last changed" timestamp (ms) for a setting. */
function getLocalTimestamp(key: string): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = localStorage.getItem(key);
    return raw ? parseInt(raw, 10) || 0 : 0;
  } catch {
    return 0;
  }
}

/** Record "now" as the last time this setting was changed locally. */
function setLocalTimestamp(key: string, ts: number): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, String(ts));
  } catch {
    // ignore
  }
}

const DATA_CHANGED_EVENT = "zeyva_data_changed";

function getJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch (err) {
    console.error(`Error reading ${key} from localStorage:`, err);
    return fallback;
  }
}

function setJson<T>(key: string, value: T): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
    notifyDataChanged();
  } catch (err) {
    console.error(`Error writing ${key} to localStorage:`, err);
  }
}

export function notifyDataChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(DATA_CHANGED_EVENT));
  }
}

export function subscribeDataChanges(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => callback();
  window.addEventListener(DATA_CHANGED_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(DATA_CHANGED_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

/* =========================================================================
   CLOUD ERROR REPORTING (so the Admin Panel can tell you when a change
   was saved only on this device and did NOT reach the cloud database)
========================================================================= */
const CLOUD_ERROR_EVENT = "a2n_cloud_error";

function reportCloudError(what: string, error: unknown): void {
  const msg =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message)
      : String(error);
  console.warn(`Supabase ${what} error:`, error);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CLOUD_ERROR_EVENT, { detail: `${what}: ${msg}` }));
  }
}

export function subscribeCloudErrors(callback: (message: string) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => callback(String((e as CustomEvent).detail || "Unknown error"));
  window.addEventListener(CLOUD_ERROR_EVENT, handler);
  return () => window.removeEventListener(CLOUD_ERROR_EVENT, handler);
}

/** Cloud stores each product image as text (a JSON string or a plain URL). */
function parseCloudImages(raw: unknown, fallbackAlt: string): ProductImage[] {
  if (!Array.isArray(raw)) return [];
  const out: ProductImage[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const t = item.trim();
      if (t.startsWith("{")) {
        try {
          const o = JSON.parse(t);
          if (o && typeof o.src === "string") {
            out.push({ src: o.src, alt: typeof o.alt === "string" ? o.alt : fallbackAlt });
            continue;
          }
        } catch {
          // not JSON, treat as a plain URL below
        }
      }
      out.push({ src: item, alt: fallbackAlt });
    } else if (item && typeof item === "object" && typeof (item as { src?: unknown }).src === "string") {
      const o = item as ProductImage;
      out.push({ src: o.src, alt: o.alt || fallbackAlt });
    }
  }
  return out;
}

/* =========================================================================
   PRODUCTS
========================================================================= */
export function getStoredProducts(): Product[] {
  const items = getJson<Product[]>(KEYS.PRODUCTS, DEFAULT_PRODUCTS);
  if (!Array.isArray(items) || items.length === 0) return DEFAULT_PRODUCTS;
  return items.map((p) => {
    let next = p;
    if (next.name === "Period Pain Relief Heating Pad") {
      next = { ...next, name: "A2N-Store Period Pain Relief Heating Pad" };
    }
    // Brand rename: older saved data may still say "Zeyva Care"
    if (/Zeyva Care/.test(next.name) || /Zeyva Care/.test(next.subtitle || "")) {
      next = {
        ...next,
        name: next.name.replace(/Zeyva Care/g, "A2N-Store"),
        subtitle: (next.subtitle || "").replace(/Zeyva Care/g, "A2N-Store"),
      };
    }
    return next;
  });
}

export function saveStoredProducts(products: Product[]): void {
  const previous = getStoredProducts();
  const now = Date.now();
  setLocalTimestamp(KEYS.PRODUCTS_TS, now);
  setJson(KEYS.PRODUCTS, products);

  // Sync with Supabase in background
  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        for (const prod of products) {
          const { error } = await supabase.from("products").upsert({
            id: prod.id,
            name: prod.name,
            subtitle: prod.subtitle,
            price: prod.price,
            compare_at: prod.compareAt,
            badge: prod.badge,
            description: prod.description,
            images: prod.images,
            features: prod.features,
            is_active: prod.isActive ?? true,
            updated_at: new Date(now).toISOString(),
          });
          if (error) {
            reportCloudError("products", error);
            return;
          }
        }
        // Remove products deleted in the admin panel
        const currentIds = new Set(products.map((p) => p.id));
        for (const old of previous) {
          if (!currentIds.has(old.id)) {
            await supabase.from("products").delete().eq("id", old.id);
          }
        }
      } catch (e) {
        reportCloudError("products", e);
      }
    })();
  }
}

/* =========================================================================
   BUNDLES & VISIBILITY
========================================================================= */
export function getStoredBundles(): Bundle[] {
  const items = getJson<Bundle[]>(KEYS.BUNDLES, DEFAULT_BUNDLES);
  return Array.isArray(items) && items.length > 0 ? items : DEFAULT_BUNDLES;
}

export function saveStoredBundles(bundles: Bundle[]): void {
  const previous = getStoredBundles();
  const now = Date.now();
  setLocalTimestamp(KEYS.BUNDLES_TS, now);
  setJson(KEYS.BUNDLES, bundles);

  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        for (const b of bundles) {
          const { error } = await supabase.from("bundles").upsert({
            id: b.id,
            quantity: b.quantity,
            free_items: b.freeItems || 0,
            total_pieces: b.totalPieces || b.quantity,
            label: b.label,
            sublabel: b.sublabel || null,
            price: b.price,
            savings: b.savings || 0,
            badge: b.badge || null,
            popular: b.popular || false,
          });
          if (error) {
            reportCloudError("bundles", error);
            return;
          }
        }
        const currentIds = new Set(bundles.map((b) => b.id));
        for (const old of previous) {
          if (!currentIds.has(old.id)) {
            await supabase.from("bundles").delete().eq("id", old.id);
          }
        }
        // Remember when bundles last changed, so other devices know which copy is newer
        const { error: tsError } = await supabase.from("store_settings").upsert(
          { key: "bundles_ts", value: { ts: now }, updated_at: new Date(now).toISOString() },
          { onConflict: "key" }
        );
        if (tsError) reportCloudError("bundles", tsError);
      } catch (e) {
        reportCloudError("bundles", e);
      }
    })();
  }
}

export function getStoredBundlesVisible(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = localStorage.getItem(KEYS.BUNDLES_VISIBLE);
    if (raw === null) {
      return false; // Default hidden
    }
    return raw === "true";
  } catch {
    return false;
  }
}

export function saveStoredBundlesVisible(visible: boolean): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(KEYS.BUNDLES_VISIBLE, visible ? "true" : "false");
    const now = Date.now();
    setLocalTimestamp(KEYS.BUNDLES_VISIBLE_TS, now);
    notifyDataChanged();

    const supabase = getSupabase();
    if (supabase) {
      (async () => {
        try {
          const { error } = await supabase.from("store_settings").upsert(
            {
              key: "bundles_visible",
              value: { visible },
              updated_at: new Date(now).toISOString(),
            },
            { onConflict: "key" }
          );
          if (error) reportCloudError("settings", error);
        } catch (err) {
          reportCloudError("settings", err);
        }
      })();
    }
  } catch (err) {
    console.error("Error saving bundles visibility:", err);
  }
}

/* =========================================================================
   FAQS
========================================================================= */
export function getStoredFaqs(): FAQItem[] {
  const items = getJson<FAQItem[]>(KEYS.FAQS, DEFAULT_FAQS);
  return Array.isArray(items) && items.length > 0 ? items : DEFAULT_FAQS;
}

export function saveStoredFaqs(faqs: FAQItem[]): void {
  const previous = getStoredFaqs();
  setJson(KEYS.FAQS, faqs);

  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        for (let i = 0; i < faqs.length; i++) {
          const f = faqs[i];
          const { error } = await supabase.from("faqs").upsert({
            id: f.id,
            question: f.question,
            answer: f.answer,
            order_index: i,
          });
          if (error) {
            reportCloudError("faqs", error);
            return;
          }
        }
        const currentIds = new Set(faqs.map((f) => f.id));
        for (const old of previous) {
          if (!currentIds.has(old.id)) {
            await supabase.from("faqs").delete().eq("id", old.id);
          }
        }
      } catch (e) {
        reportCloudError("faqs", e);
      }
    })();
  }
}

/* =========================================================================
   SOCIAL LINKS (Footer icons — editable from Admin Panel)
========================================================================= */
const DEFAULT_SOCIAL_LINKS: SocialLinks = {
  facebook: "",
  instagram: "",
  tiktok: "",
};

export function getStoredSocialLinks(): SocialLinks {
  return getJson<SocialLinks>(KEYS.SOCIAL_LINKS, DEFAULT_SOCIAL_LINKS);
}

export function saveStoredSocialLinks(links: SocialLinks): void {
  setJson(KEYS.SOCIAL_LINKS, links);
  const now = Date.now();
  setLocalTimestamp(KEYS.SOCIAL_LINKS_TS, now);

  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        const { error } = await supabase.from("store_settings").upsert(
          {
            key: "social_links",
            value: links,
            updated_at: new Date(now).toISOString(),
          },
          { onConflict: "key" }
        );
        if (error) reportCloudError("social links", error);
      } catch (err) {
        reportCloudError("social links", err);
      }
    })();
  }
}

/* =========================================================================
   STORE LOGO (uploaded from Admin Panel → Settings)
   Stored as a small image data-URL string. Empty string = no logo (text logo).
========================================================================= */
export function getStoredLogo(): string {
  const v = getJson<string>(KEYS.LOGO, "");
  return typeof v === "string" ? v : "";
}

/** Returns false if the browser could not store it (e.g. storage full). */
export function saveStoredLogo(src: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    localStorage.setItem(KEYS.LOGO, JSON.stringify(src));
  } catch (err) {
    console.error("Error saving logo:", err);
    return false;
  }
  const now = Date.now();
  setLocalTimestamp(KEYS.LOGO_TS, now);
  notifyDataChanged();

  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        const { error } = await supabase.from("store_settings").upsert(
          {
            key: "logo",
            value: { src },
            updated_at: new Date(now).toISOString(),
          },
          { onConflict: "key" }
        );
        if (error) reportCloudError("logo", error);
      } catch (err) {
        reportCloudError("logo", err);
      }
    })();
  }
  return true;
}

/* =========================================================================
   REVIEWS & MODERATION
========================================================================= */
export function getStoredReviews(): ReviewItem[] {
  const items = getJson<ReviewItem[]>(KEYS.REVIEWS, DEFAULT_REVIEWS);
  if (!Array.isArray(items) || items.length === 0) return DEFAULT_REVIEWS;
  return items.map((r) => ({
    ...r,
    status: r.status || "approved",
  }));
}

export function saveStoredReviews(reviews: ReviewItem[]): void {
  const previous = getStoredReviews();
  setJson(KEYS.REVIEWS, reviews);

  // Push every change (approve/reject/edit/add) to Supabase so it survives
  // a page refresh or cloud re-sync instead of only living in localStorage.
  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        for (const r of reviews) {
          await supabase.from("reviews").upsert({
            id: r.id,
            name: r.name,
            location: r.location || "Pakistan",
            rating: r.rating,
            title: r.title || null,
            body: r.body,
            verified: r.verified ?? true,
            date: r.date || "Recent",
            status: r.status || "approved",
            google_review: r.googleReview ?? true,
            user_type: r.userType || "Verified Customer",
            avatar_color: r.avatarColor,
            likes: r.likes || 0,
            media: r.media || [],
          });
        }

        // Remove from Supabase anything that was deleted locally
        const currentIds = new Set(reviews.map((r) => r.id));
        const removedIds = previous
          .filter((r) => !currentIds.has(r.id))
          .map((r) => r.id);
        for (const id of removedIds) {
          await supabase.from("reviews").delete().eq("id", id);
        }
      } catch (err) {
        console.warn("Supabase reviews sync error:", err);
      }
    })();
  }
}

export function getMySubmittedReviewIds(): string[] {
  return getJson<string[]>(KEYS.MY_SUBMITTED_REVIEWS, []);
}

export function submitUserReview(
  data: Omit<ReviewItem, "id" | "status" | "date">
): ReviewItem {
  const newId = `rev-user-${Date.now()}`;
  const colors = ["#e5927b", "#c9a875", "#b28bc2", "#d67560", "#6366f1", "#10b981"];
  const randomColor = colors[Math.floor(Math.random() * colors.length)];

  const newReview: ReviewItem = {
    ...data,
    id: newId,
    date: "Just now",
    createdAt: Date.now(),
    status: "approved", // Goes live immediately for all users; admin can still reject/delete later
    googleReview: true,
    userType: "Verified Customer",
    avatarColor: randomColor,
    likes: 0,
  };

  const existing = getStoredReviews();
  saveStoredReviews([newReview, ...existing]);

  const myIds = getMySubmittedReviewIds();
  if (!myIds.includes(newId)) {
    setJson(KEYS.MY_SUBMITTED_REVIEWS, [newId, ...myIds]);
  }

  // Insert to Supabase cloud table if connected
  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        await supabase.from("reviews").insert({
          id: newReview.id,
          name: newReview.name,
          location: newReview.location || "Pakistan",
          rating: newReview.rating,
          title: newReview.title || null,
          body: newReview.body,
          verified: newReview.verified ?? true,
          date: "Just now",
          status: "approved",
          google_review: true,
          user_type: newReview.userType || "Verified Customer",
          avatar_color: newReview.avatarColor,
          likes: 0,
          media: newReview.media || [],
        });
      } catch (err) {
        console.warn("Supabase review submit sync error:", err);
      }
    })();
  }

  return newReview;
}

export function approveReview(id: string): void {
  const reviews = getStoredReviews();
  const next = reviews.map((r) => (r.id === id ? { ...r, status: "approved" as const } : r));
  saveStoredReviews(next);

  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        await supabase.from("reviews").update({ status: "approved" }).eq("id", id);
      } catch (err) {
        console.warn("Supabase approve sync error:", err);
      }
    })();
  }
}

export function rejectReview(id: string): void {
  const reviews = getStoredReviews();
  const next = reviews.map((r) => (r.id === id ? { ...r, status: "rejected" as const } : r));
  saveStoredReviews(next);

  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        await supabase.from("reviews").update({ status: "rejected" }).eq("id", id);
      } catch (err) {
        console.warn("Supabase reject sync error:", err);
      }
    })();
  }
}

export function deleteReview(id: string): void {
  const reviews = getStoredReviews();
  const next = reviews.filter((r) => r.id !== id);
  saveStoredReviews(next);

  const supabase = getSupabase();
  if (supabase) {
    (async () => {
      try {
        await supabase.from("reviews").delete().eq("id", id);
      } catch (err) {
        console.warn("Supabase delete sync error:", err);
      }
    })();
  }
}

export function toggleLikeReview(id: string): void {
  const reviews = getStoredReviews();
  let updatedLikes = 0;
  const next = reviews.map((r) => {
    if (r.id === id) {
      updatedLikes = (r.likes || 0) + 1;
      return { ...r, likes: updatedLikes };
    }
    return r;
  });
  saveStoredReviews(next);

  const supabase = getSupabase();
  if (supabase && updatedLikes > 0) {
    (async () => {
      try {
        await supabase.from("reviews").update({ likes: updatedLikes }).eq("id", id);
      } catch (err) {
        console.warn("Supabase like sync error:", err);
      }
    })();
  }
}

/* =========================================================================
   CLOUD SYNC INITIALIZATION (Pulls latest data from Supabase)
========================================================================= */
export async function syncWithSupabase(): Promise<{ success: boolean; message: string }> {
  const supabase = getSupabase();
  if (!supabase || !isSupabaseConfigured()) {
    return { success: false, message: "Supabase credentials not set yet. Running on local storage." };
  }

  try {
    // 0. Sync products & bundles (so price/image/offer changes reach every device)
    const { data: prodData } = await supabase
      .from("products")
      .select("*")
      .order("created_at", { ascending: true });

    if (Array.isArray(prodData) && prodData.length > 0) {
      const cloudTs = Math.max(
        ...prodData.map((r) => (r.updated_at ? new Date(r.updated_at).getTime() : 0))
      );
      const localTs = getLocalTimestamp(KEYS.PRODUCTS_TS);
      if (cloudTs >= localTs) {
        const mappedProducts: Product[] = prodData.map((r) => {
          const images = parseCloudImages(r.images, r.name || "Product");
          return {
            id: r.id,
            name: r.name,
            subtitle: r.subtitle || "",
            price: Number(r.price) || 0,
            compareAt: Number(r.compare_at) || 0,
            badge: r.badge || "",
            description: r.description || "",
            images: images.length > 0 ? images : DEFAULT_PRODUCTS[0].images,
            features: Array.isArray(r.features) ? r.features : [],
            isActive: r.is_active ?? true,
          };
        });
        setJson(KEYS.PRODUCTS, mappedProducts);
        setLocalTimestamp(KEYS.PRODUCTS_TS, cloudTs);
      }
    }

    const { data: bundleData } = await supabase
      .from("bundles")
      .select("*")
      .order("id", { ascending: true });

    if (Array.isArray(bundleData) && bundleData.length > 0) {
      const { data: bundleTsRow } = await supabase
        .from("store_settings")
        .select("*")
        .eq("key", "bundles_ts")
        .limit(1)
        .maybeSingle();
      const cloudTs = bundleTsRow?.value?.ts ? Number(bundleTsRow.value.ts) || 0 : 0;
      const localTs = getLocalTimestamp(KEYS.BUNDLES_TS);
      if (cloudTs >= localTs) {
        const mappedBundles: Bundle[] = bundleData.map((r) => ({
          id: r.id,
          quantity: r.quantity,
          freeItems: r.free_items || 0,
          totalPieces: r.total_pieces || r.quantity,
          label: r.label,
          sublabel: r.sublabel || undefined,
          price: r.price,
          savings: r.savings || 0,
          badge: r.badge || undefined,
          popular: !!r.popular,
        }));
        setJson(KEYS.BUNDLES, mappedBundles);
        setLocalTimestamp(KEYS.BUNDLES_TS, cloudTs);
      }
    }

    // 1. Sync reviews
    const { data: revData, error: revError } = await supabase
      .from("reviews")
      .select("*")
      .order("created_at", { ascending: false });

    if (!revError && Array.isArray(revData) && revData.length > 0) {
      const mappedReviews: ReviewItem[] = revData.map((r) => ({
        id: r.id,
        name: r.name,
        location: r.location || "Pakistan",
        rating: r.rating,
        title: r.title || "",
        body: r.body,
        verified: r.verified ?? true,
        date: r.date || "Recent",
        createdAt: r.created_at ? new Date(r.created_at).getTime() : undefined,
        status: r.status || "approved",
        googleReview: r.google_review ?? true,
        userType: r.user_type || "Verified Customer",
        avatarColor: r.avatar_color || "#e5927b",
        likes: r.likes || 0,
        media: r.media || [],
      }));
      setJson(KEYS.REVIEWS, mappedReviews);
    }

    // 2. Sync settings (bundles visibility)
    // .maybeSingle() (not .single()) so this never throws if the row is
    // missing or if duplicate rows exist from an older buggy upsert;
    // ordering by updated_at picks the most recent value in that case.
    const { data: setData } = await supabase
      .from("store_settings")
      .select("*")
      .eq("key", "bundles_visible")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (setData && setData.value && typeof setData.value.visible === "boolean") {
      // Guard against a race where this fetch was kicked off before a more
      // recent local toggle (e.g. admin just flipped the switch) — only
      // apply the cloud value if it's actually newer than our local change,
      // otherwise a slow initial sync could silently undo a fresh toggle
      // a few seconds after the user made it.
      const cloudTs = setData.updated_at ? new Date(setData.updated_at).getTime() : 0;
      const localTs = getLocalTimestamp(KEYS.BUNDLES_VISIBLE_TS);
      if (cloudTs >= localTs) {
        setJson(KEYS.BUNDLES_VISIBLE, setData.value.visible ? "true" : "false");
        setLocalTimestamp(KEYS.BUNDLES_VISIBLE_TS, cloudTs);
      }
    }

    // 2b. Sync settings (social links)
    const { data: socialData } = await supabase
      .from("store_settings")
      .select("*")
      .eq("key", "social_links")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (socialData && socialData.value) {
      const cloudTs = socialData.updated_at ? new Date(socialData.updated_at).getTime() : 0;
      const localTs = getLocalTimestamp(KEYS.SOCIAL_LINKS_TS);
      if (cloudTs >= localTs) {
        setJson(KEYS.SOCIAL_LINKS, socialData.value as SocialLinks);
        setLocalTimestamp(KEYS.SOCIAL_LINKS_TS, cloudTs);
      }
    }

    // 2c. Sync settings (store logo)
    const { data: logoData } = await supabase
      .from("store_settings")
      .select("*")
      .eq("key", "logo")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (logoData && logoData.value && typeof logoData.value.src === "string") {
      const cloudTs = logoData.updated_at ? new Date(logoData.updated_at).getTime() : 0;
      const localTs = getLocalTimestamp(KEYS.LOGO_TS);
      if (cloudTs >= localTs) {
        setJson(KEYS.LOGO, logoData.value.src);
        setLocalTimestamp(KEYS.LOGO_TS, cloudTs);
      }
    }

    // 3. Sync FAQs
    const { data: faqData } = await supabase
      .from("faqs")
      .select("*")
      .order("order_index", { ascending: true });

    if (Array.isArray(faqData) && faqData.length > 0) {
      const mappedFaqs: FAQItem[] = faqData.map((f) => ({
        id: f.id,
        question: f.question,
        answer: f.answer,
      }));
      setJson(KEYS.FAQS, mappedFaqs);
    }

    notifyDataChanged();
    return { success: true, message: "Connected & synced with Supabase Database! ✨" };
  } catch (err) {
    console.warn("Error syncing with Supabase:", err);
    return { success: false, message: "Could not reach Supabase. Working with local cache." };
  }
}

/* =========================================================================
   ADMIN AUTH & DEFAULTS
========================================================================= */
export function resetAllToDefaults(): void {
  setJson(KEYS.PRODUCTS, DEFAULT_PRODUCTS);
  setJson(KEYS.BUNDLES, DEFAULT_BUNDLES);
  setJson(KEYS.FAQS, DEFAULT_FAQS);
  setJson(KEYS.REVIEWS, DEFAULT_REVIEWS);
  setJson(KEYS.MY_SUBMITTED_REVIEWS, []);
  setJson(KEYS.SOCIAL_LINKS, DEFAULT_SOCIAL_LINKS);
  saveStoredBundlesVisible(false);
}

export function isAdminAuthenticated(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(KEYS.AUTH) === "true";
  } catch {
    return false;
  }
}

export function setAdminAuthenticated(val: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (val) {
      localStorage.setItem(KEYS.AUTH, "true");
    } else {
      localStorage.removeItem(KEYS.AUTH);
    }
  } catch (err) {
    console.error("Error setting auth state:", err);
  }
}
