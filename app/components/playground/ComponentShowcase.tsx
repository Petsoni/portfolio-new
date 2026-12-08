import React from "react";
import BackLink from "@/app/components/BackLink";
import { sourceUrl } from "@/lib/profile";
import "./ComponentShowcase.scss";

interface ComponentShowcaseProps {
  title: string;
  description: string;
  /** Repo-relative path of the component, for the "View source" link. */
  sourcePath: string;
  /** The stage: a ShowcaseStage holding the live demo. */
  children: React.ReactNode;
}

/**
 * Shared scaffold for a component's dedicated playground page: back link,
 * title, short description, the stage with the live demo, and a link to
 * its source once the repository is public. Every showcased component gets
 * its own page from this. Everything renders visible on the server; the
 * entrance is the CSS .enter stagger.
 */
function ComponentShowcase({
  title,
  description,
  sourcePath,
  children,
}: ComponentShowcaseProps) {
  const source = sourceUrl(sourcePath);

  return (
    <section className="section component-showcase">
      {/* Anchor to the playground section: the visitor lands back where
          they left. */}
      <BackLink href="/#playground" />
      <h1 className="enter" style={{ "--i": 1 } as React.CSSProperties}>
        {title}
      </h1>
      <p className="enter" style={{ "--i": 2 } as React.CSSProperties}>
        {description}
      </p>
      {children}
      {source && (
        <p
          className="showcase-source enter"
          style={{ "--i": 4 } as React.CSSProperties}
        >
          <a href={source} target="_blank" rel="noreferrer" data-sound="swoosh">
            View source
          </a>
        </p>
      )}
    </section>
  );
}

export default ComponentShowcase;
