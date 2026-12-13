import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

export type Crumb = {
  label: string;
  to?: "/" | "/detailing" | "/exclusieve-detailing" | "/carwash";
};

export function PageIntro({
  label,
  title,
  text,
  image,
  imageAlt = "",
  crumbs,
  children,
}: {
  label: string;
  title: ReactNode;
  text: string;
  image?: string;
  imageAlt?: string;
  crumbs?: Crumb[];
  children?: ReactNode;
}) {
  return (
    <section className={`aw-intro ${image ? "aw-intro--image" : ""}`}>
      {image && <img src={image} alt={imageAlt} fetchPriority="high" width={1792} height={1008} />}
      <div className="aw-container aw-intro__content">
        {crumbs && (
          <nav aria-label="Kruimelpad" className="aw-crumbs">
            <ol>
              <li>
                <Link to="/">Home</Link>
              </li>
              {crumbs.map((c) => (
                <li key={c.label}>
                  {c.to ? (
                    <Link to={c.to}>{c.label}</Link>
                  ) : (
                    <span aria-current="page">{c.label}</span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
        )}
        <span className="aw-label">{label}</span>
        <h1 className="aw-h1">{title}</h1>
        <p className="aw-lead">{text}</p>
        {children && <div className="aw-actions">{children}</div>}
      </div>
    </section>
  );
}
