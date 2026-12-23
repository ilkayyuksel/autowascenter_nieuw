import { Link, useRouter } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import {
  galleryCategories,
  imageUrl,
  srcSet,
  type GalleryFilter,
  type GalleryItem,
  type GalleryResult,
} from "@/lib/public-gallery";
import { useSiteAuth } from "./admin-access";
import { PageIntro } from "./page-intro";

/**
 * Public gallery (F4.11): the published photos from the API, in the owner's order. Uploaded photos
 * come from the API in three widths (srcset); built-in images from the website. No demo photos.
 */
export function GalleryPage({ result, filter }: { result: GalleryResult; filter: GalleryFilter }) {
  return (
    <>
      <PageIntro
        label="Galerij"
        title="Ons werk in beeld."
        text="Foto's van onze carwash en detailing in Sint-Niklaas en bij klanten op locatie."
        crumbs={[{ label: "Galerij" }]}
      />
      <section className="aw-section" aria-labelledby="gallery-title">
        <div className="aw-container">
          <h2 className="sr-only" id="gallery-title">
            Foto's
          </h2>
          {result.status === "ok" ? (
            <GalleryGrid items={result.items} filter={filter} />
          ) : (
            <GalleryUnavailable />
          )}
        </div>
      </section>
    </>
  );
}

function GalleryUnavailable() {
  const router = useRouter();
  return (
    <div className="aw-gallery__state" role="status" data-testid="gallery-unavailable">
      <p>De galerij is tijdelijk niet beschikbaar.</p>
      <button type="button" className="aw-btn aw-btn--ghost" onClick={() => router.invalidate()}>
        <RotateCcw size={16} aria-hidden="true" /> Opnieuw proberen
      </button>
    </div>
  );
}

function GalleryGrid({ items, filter }: { items: GalleryItem[]; filter: GalleryFilter }) {
  const { apiOrigin } = useSiteAuth();
  const shown = filter === "alles" ? items : items.filter((i) => i.category === filter);
  const present = new Set(items.map((i) => i.category));
  return (
    <>
      <nav className="aw-gallery__filter" aria-label="Categorie">
        {galleryCategories
          .filter((c) => c.value === "alles" || present.has(c.value))
          .map((c) => (
            <Link
              key={c.value}
              to="/galerij"
              search={c.value === "alles" ? {} : { categorie: c.value }}
              aria-current={filter === c.value ? "page" : undefined}
              className={filter === c.value ? "is-active" : undefined}
              resetScroll={false}
            >
              {c.label}
            </Link>
          ))}
      </nav>
      {shown.length === 0 ? (
        <p className="aw-gallery__state" role="status">
          Hier staan nog geen foto's. Kom binnenkort terug.
        </p>
      ) : (
        <ul className="aw-gallery" data-testid="public-gallery">
          {shown.map((item, index) => (
            <li key={item.id}>
              <figure>
                <img
                  src={imageUrl(item.image.src, apiOrigin)}
                  srcSet={srcSet(item, apiOrigin)}
                  sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                  width={item.image.width ?? 1280}
                  height={item.image.height ?? 853}
                  alt={item.alt}
                  loading={index < 3 ? "eager" : "lazy"}
                  decoding="async"
                />
                {item.afterImage && (
                  <img
                    src={imageUrl(item.afterImage, apiOrigin)}
                    alt={`${item.alt} (na de behandeling)`}
                    loading="lazy"
                    decoding="async"
                  />
                )}
                <figcaption>
                  <span className="aw-gallery__tag">
                    {item.category === "carwash" ? "Carwash" : "Detailing"}
                  </span>
                  <strong>{item.title}</strong>
                  {item.description && <span>{item.description}</span>}
                </figcaption>
              </figure>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
