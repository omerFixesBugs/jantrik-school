import {
  WEBSITE_PAGE_PATHS,
  WEBSITE_PERSON_GROUPS,
  WEBSITE_WORDS,
  formatDate,
  pickText,
  safeHref,
  websitePageForPath,
  type BiText,
  type WebsiteBlock,
  type WebsitePageKind,
  type WebsitePersonGroup,
  type WebsiteSnapshot,
  type WebsiteSnapshotPage,
  type WebsiteSnapshotPerson,
  type WebsiteSnapshotPicture,
  type WebsiteSnapshotPost,
  type WebsiteWords,
} from '@jantrik/shared';
import type { ComponentType, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/*
 * The institute's website, drawn from its snapshot (phase 2 item 8c). Plain markup: no state, no
 * effects, no HTML from the content (P2-8c.4): every text is a React text node, a link is clickable
 * only when safeHref() passes it (else its label is plain text), and the phone menu is a
 * <details> element, so the site carries no script of its own. The preview passes in-app links
 * and authed pictures; the public site (phase 3) will pass its own.
 */

export type SiteLang = 'bn' | 'en';

export interface SiteParts {
  /** The address of a site path ('' home, 'about', 'p/<path>', 'notices/<id>') in this language. */
  href: (path: string) => string;
  /** The same page in the other language. */
  otherLanguageHref: string;
  /** The link element for the site's own pages (the app's router link in the preview). */
  Link: ComponentType<{
    href: string;
    className?: string;
    children: ReactNode;
    'aria-current'?: 'page';
    hrefLang?: string;
    lang?: string;
  }>;
  /** A gallery picture (its bytes come from an image route). */
  Picture: ComponentType<{ picture: WebsiteSnapshotPicture; alt: string; className?: string }>;
  /** The institute's logo (drawn only when the profile has one). */
  Logo: ComponentType<{ className?: string }>;
}

interface Ctx {
  site: WebsiteSnapshot;
  lang: SiteLang;
  words: WebsiteWords;
  parts: SiteParts;
  kind: WebsitePageKind | 'OWN';
  pictures: Map<string, WebsiteSnapshotPicture>;
}

/** A text in the page's language; English left empty shows the Bangla, marked lang="bn" (P2-8c.6). */
function Bi({
  text,
  ctx,
  as: Tag = 'span',
  className,
}: {
  text: BiText;
  ctx: Pick<Ctx, 'lang'>;
  as?: 'span' | 'p' | 'h1' | 'h2' | 'h3' | 'li' | 'figcaption';
  className?: string;
}) {
  const shown = pickText(text, ctx.lang);
  return (
    <Tag className={className} lang={shown.lang === ctx.lang ? undefined : shown.lang}>
      {shown.text}
    </Tag>
  );
}

const plain = (text: BiText, lang: SiteLang) => pickText(text, lang).text;

/** The whole site at one path: header, the page (or a notice, or "not found"), footer. */
export function SiteView({
  site,
  path,
  lang,
  parts,
}: {
  site: WebsiteSnapshot;
  path: readonly string[];
  lang: SiteLang;
  parts: SiteParts;
}) {
  const at = websitePageForPath(path);
  const page = at ? site.pages.find((p) => p.path === at.path) : undefined;
  const ctx: Ctx = {
    site,
    lang,
    words: WEBSITE_WORDS[lang],
    parts,
    kind: page?.kind ?? 'HOME',
    pictures: new Map(site.pictures.map((p) => [p.id, p])),
  };
  const post = at?.postId ? site.posts.find((p) => p.id === at.postId) : undefined;
  let main: ReactNode;
  if (!at || !page || (at.postId && !post)) main = <NotFound ctx={ctx} />;
  else if (post) main = <PostPage ctx={ctx} post={post} />;
  else main = <Page ctx={ctx} page={page} />;
  return (
    <div
      lang={lang}
      className="@container flex min-h-full flex-col bg-background text-foreground"
      data-testid="website-site"
      data-template={site.template}
    >
      <Header ctx={ctx} current={at ? at.path : null} />
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 @3xl:px-8">
        {main}
      </main>
      <Footer ctx={ctx} />
    </div>
  );
}

/** The menu's pages by their paths (home first), each once (P2-8c.25). */
function menuEntries(ctx: Ctx): WebsiteSnapshotPage[] {
  return [...new Set(ctx.site.menu)]
    .map((path) => ctx.site.pages.find((p) => p.path === path))
    .filter((p): p is WebsiteSnapshotPage => p !== undefined);
}

/** `current`: the site path of the page shown (a notice's is the notices page's). */
function Header({ ctx, current }: { ctx: Ctx; current: string | null }) {
  const { site, parts, words } = ctx;
  const { Link, Logo } = parts;
  const entries = menuEntries(ctx);
  const other = ctx.lang === 'bn' ? 'en' : 'bn';
  const modern = site.template === 'MODERN';
  const name = (
    <Link
      href={parts.href('')}
      className={cn(
        'flex min-h-11 min-w-0 items-center gap-3 font-semibold break-words',
        modern ? 'text-lg' : 'flex-col text-center text-2xl @3xl:text-3xl',
      )}
    >
      {site.institute.logo && (
        <Logo className={cn('shrink-0 object-contain', modern ? 'size-10' : 'size-16')} />
      )}
      <Bi text={site.institute.name} ctx={ctx} />
    </Link>
  );
  const language = (
    <Link
      href={parts.otherLanguageHref}
      hrefLang={other}
      lang={other}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md px-2 text-sm underline-offset-4 hover:underline"
    >
      {words.language}
    </Link>
  );
  const link = (p: WebsiteSnapshotPage, className: string) => (
    <Link
      href={parts.href(p.path)}
      aria-current={p.path === current ? 'page' : undefined}
      className={className}
    >
      <Bi text={p.title} ctx={ctx} />
    </Link>
  );
  const wide = (
    <ul className="hidden flex-wrap items-center gap-1 @3xl:flex">
      {entries.map((p) => (
        <li key={p.path}>
          {link(
            p,
            cn(
              'inline-flex min-h-11 items-center rounded-md px-3 font-medium',
              modern
                ? 'hover:bg-muted aria-[current=page]:text-primary-ink aria-[current=page]:underline aria-[current=page]:underline-offset-8'
                : 'hover:bg-primary-hover aria-[current=page]:bg-primary-hover',
            ),
          )}
        </li>
      ))}
    </ul>
  );
  const narrow = (
    <details className="group w-full @3xl:hidden">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-1 font-medium">
        {words.menu}
        <span aria-hidden className="transition-transform group-open:rotate-180">
          ▾
        </span>
      </summary>
      <ul className="flex flex-col pb-2">
        {entries.map((p) => (
          <li key={p.path}>
            {link(
              p,
              cn(
                'flex min-h-11 items-center rounded-md px-3',
                modern
                  ? 'hover:bg-muted aria-[current=page]:bg-muted aria-[current=page]:font-semibold'
                  : 'hover:bg-primary-hover aria-[current=page]:bg-primary-hover aria-[current=page]:font-semibold',
              ),
            )}
          </li>
        ))}
      </ul>
    </details>
  );
  if (modern) {
    return (
      <header className="bg-card border-b">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 @3xl:px-8">
          {name}
          <div className="flex items-center gap-2">
            <nav aria-label={words.menu} className="hidden @3xl:block">
              {wide}
            </nav>
            {language}
          </div>
          <nav aria-label={words.menu} className="w-full @3xl:hidden">
            {narrow}
          </nav>
        </div>
      </header>
    );
  }
  return (
    <header className="bg-card border-b">
      <div className="mx-auto flex w-full max-w-5xl flex-col items-center gap-2 px-4 pt-3 pb-4 @3xl:px-8">
        <div className="flex w-full justify-end">{language}</div>
        {name}
      </div>
      <nav aria-label={words.menu} className="bg-primary text-primary-foreground">
        <div className="mx-auto flex w-full max-w-5xl justify-center px-4 @3xl:px-8">
          {wide}
          {narrow}
        </div>
      </nav>
    </header>
  );
}

function Page({ ctx, page }: { ctx: Ctx; page: WebsiteSnapshotPage }) {
  const { site } = ctx;
  const home = page.kind === 'HOME';
  return (
    <>
      {home && site.template === 'MODERN' ? (
        <section className="from-hero-from to-hero-to text-hero-foreground -mx-4 -mt-8 flex flex-col gap-3 bg-linear-to-br px-6 py-10 @3xl:-mx-8 @3xl:rounded-b-2xl @3xl:px-10 @3xl:py-14">
          <Bi
            as="h1"
            text={site.institute.name}
            ctx={ctx}
            className="text-3xl font-bold break-words @3xl:text-4xl"
          />
          {site.description && (
            <Bi as="p" text={site.description} ctx={ctx} className="max-w-2xl text-lg" />
          )}
        </section>
      ) : home ? (
        <Bi as="h1" text={site.institute.name} ctx={ctx} className="sr-only" />
      ) : (
        <Bi
          as="h1"
          text={page.title}
          ctx={ctx}
          className="text-2xl font-bold break-words @3xl:text-3xl"
        />
      )}
      {page.blocks.map((block, i) => (
        <Block key={i} block={block} ctx={ctx} />
      ))}
      {page.kind === 'ADMISSION' && <ApplyBox ctx={ctx} />}
    </>
  );
}

function Block({ block, ctx }: { block: WebsiteBlock; ctx: Ctx }) {
  switch (block.type) {
    case 'heading':
      return (
        <Bi
          as="h2"
          text={block.text}
          ctx={ctx}
          className="text-xl font-semibold break-words @3xl:text-2xl"
        />
      );
    case 'text':
      return (
        <Bi
          as="p"
          text={block.text}
          ctx={ctx}
          className="max-w-3xl leading-relaxed break-words whitespace-pre-line"
        />
      );
    case 'image': {
      const picture = ctx.pictures.get(block.itemId);
      return picture ? <Figure picture={picture} ctx={ctx} large /> : null;
    }
    case 'list':
      return (
        <ul className="flex max-w-3xl list-disc flex-col gap-1 ps-6 leading-relaxed">
          {block.items.map((item, i) => (
            <Bi key={i} as="li" text={item} ctx={ctx} className="break-words" />
          ))}
        </ul>
      );
    case 'link':
      return <SafeLink url={block.url} label={block.label} ctx={ctx} />;
    case 'contact':
      return <Contact ctx={ctx} />;
    case 'posts':
      return <PostList ctx={ctx} posts={ctx.site.posts.slice(0, block.count)} />;
    case 'gallery':
      return <Gallery ctx={ctx} album={block.album} count={block.count} />;
    case 'people':
      return <People ctx={ctx} group={block.group} />;
    default:
      // A block this renderer does not know (a newer snapshot): nothing, never its raw data.
      return null;
  }
}

/** A content link: an <a> only for http(s) (P2-8c.4), checked again here; else plain text. */
function SafeLink({ url, label, ctx }: { url: string; label: BiText; ctx: Ctx }) {
  const href = safeHref(url);
  if (!href) return <Bi as="p" text={label} ctx={ctx} className="break-words" />;
  return (
    <p>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="text-link inline-flex min-h-11 items-center font-medium break-all underline underline-offset-4"
      >
        <Bi text={label} ctx={ctx} />
      </a>
    </p>
  );
}

function Figure({
  picture,
  ctx,
  large,
}: {
  picture: WebsiteSnapshotPicture;
  ctx: Ctx;
  large?: boolean;
}) {
  const { Picture } = ctx.parts;
  const caption = picture.caption.bn.trim() || picture.caption.en.trim() ? picture.caption : null;
  return (
    <figure className={cn('flex flex-col gap-1.5', large && 'max-w-3xl')}>
      <Picture
        picture={picture}
        alt={plain(caption ?? picture.album, ctx.lang)}
        className={cn('bg-muted w-full rounded-lg', large ? 'h-auto' : 'aspect-[4/3] object-cover')}
      />
      {caption && (
        <Bi
          as="figcaption"
          text={caption}
          ctx={ctx}
          className="text-muted-foreground text-sm break-words"
        />
      )}
    </figure>
  );
}

function Gallery({ ctx, album, count }: { ctx: Ctx; album: string | null; count: number }) {
  const shown = ctx.site.pictures.filter((p) => album === null || p.album.bn === album);
  const pictures = shown.slice(0, count);
  if (pictures.length === 0) {
    return <p className="text-muted-foreground">{ctx.words.noPictures}</p>;
  }
  const grid = (list: WebsiteSnapshotPicture[]) => (
    <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-3 @4xl:grid-cols-4">
      {list.map((p) => (
        <Figure key={p.id} picture={p} ctx={ctx} />
      ))}
    </div>
  );
  // The gallery page shows each album under its name; elsewhere a row of the latest.
  if (ctx.kind !== 'GALLERY' || album !== null) return grid(pictures);
  const albums = [...new Set(pictures.map((p) => p.album.bn))];
  return (
    <div className="flex flex-col gap-6">
      {albums.map((name) => {
        const list = pictures.filter((p) => p.album.bn === name);
        return (
          <section key={name} className="flex flex-col gap-3">
            <Bi as="h2" text={list[0]!.album} ctx={ctx} className="text-xl font-semibold" />
            {grid(list)}
          </section>
        );
      })}
    </div>
  );
}

/**
 * The people (phase 2a): one group, or every group that has someone under its name. Names,
 * designations and a gallery picture only (P2-8c.3); a person without one shows the text alone.
 */
function People({ ctx, group }: { ctx: Ctx; group: WebsitePersonGroup | null }) {
  const groups = group ? [group] : WEBSITE_PERSON_GROUPS;
  const lists = groups
    .map((g) => ({ group: g, people: ctx.site.people.filter((p) => p.group === g) }))
    .filter((l) => l.people.length > 0);
  if (lists.length === 0) return <p className="text-muted-foreground">{ctx.words.noPeople}</p>;
  const grid = (people: WebsiteSnapshotPerson[]) => (
    <ul className="grid gap-3 @2xl:grid-cols-2 @4xl:grid-cols-3" data-testid="website-people">
      {people.map((p) => (
        <PersonCard key={p.id} person={p} ctx={ctx} />
      ))}
    </ul>
  );
  if (group) return grid(lists[0]!.people);
  return (
    <div className="flex flex-col gap-6">
      {lists.map((l) => (
        <section key={l.group} className="flex flex-col gap-3">
          <h2 className="text-xl font-semibold">{ctx.words.groups[l.group]}</h2>
          {grid(l.people)}
        </section>
      ))}
    </div>
  );
}

function PersonCard({ person, ctx }: { person: WebsiteSnapshotPerson; ctx: Ctx }) {
  const { Picture } = ctx.parts;
  const picture = person.pictureId ? ctx.pictures.get(person.pictureId) : undefined;
  const designation =
    person.designation.bn.trim() || person.designation.en.trim() ? person.designation : null;
  return (
    <li className="bg-card flex min-h-20 items-center gap-3 rounded-lg border p-3">
      {picture && (
        <Picture
          picture={picture}
          alt={plain(person.name, ctx.lang)}
          className="bg-muted size-16 shrink-0 rounded-full object-cover"
        />
      )}
      <div className="flex min-w-0 flex-col gap-0.5">
        <Bi as="h3" text={person.name} ctx={ctx} className="font-semibold break-words" />
        {designation && (
          <Bi
            as="p"
            text={designation}
            ctx={ctx}
            className="text-muted-foreground text-sm break-words"
          />
        )}
      </div>
    </li>
  );
}

function PostList({ ctx, posts }: { ctx: Ctx; posts: WebsiteSnapshotPost[] }) {
  const { Link } = ctx.parts;
  if (posts.length === 0) return <p className="text-muted-foreground">{ctx.words.noNotices}</p>;
  return (
    <ul className="flex flex-col gap-3" data-testid="website-posts">
      {posts.map((p) => (
        <li key={p.id} className="bg-card flex flex-col gap-1 rounded-lg border p-4">
          <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
            <time dateTime={p.postedOn}>{formatDate(p.postedOn, ctx.lang, 'long')}</time>
            {p.pinned && (
              <span className="bg-warning-soft text-foreground rounded-full px-2 py-0.5 text-xs font-medium">
                {ctx.words.pinned}
              </span>
            )}
          </div>
          <h3 className="font-semibold">
            <Link
              href={ctx.parts.href(`${WEBSITE_PAGE_PATHS.NOTICES}/${p.id}`)}
              className="flex min-h-11 items-center break-words underline-offset-4 hover:underline"
            >
              <Bi text={p.title} ctx={ctx} />
            </Link>
          </h3>
          <Bi
            as="p"
            text={p.body}
            ctx={ctx}
            className="text-muted-foreground line-clamp-3 break-words whitespace-pre-line"
          />
        </li>
      ))}
    </ul>
  );
}

function PostPage({ ctx, post }: { ctx: Ctx; post: WebsiteSnapshotPost }) {
  const { Link } = ctx.parts;
  return (
    <article className="flex max-w-3xl flex-col gap-4">
      <Link
        href={ctx.parts.href(WEBSITE_PAGE_PATHS.NOTICES)}
        className="text-link inline-flex min-h-11 w-fit items-center underline-offset-4 hover:underline"
      >
        ← {ctx.words.back}
      </Link>
      <Bi as="h1" text={post.title} ctx={ctx} className="text-2xl font-bold break-words" />
      <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
        <time dateTime={post.postedOn}>{formatDate(post.postedOn, ctx.lang, 'long')}</time>
        {post.pinned && (
          <span className="bg-warning-soft text-foreground rounded-full px-2 py-0.5 text-xs font-medium">
            {ctx.words.pinned}
          </span>
        )}
      </div>
      <Bi
        as="p"
        text={post.body}
        ctx={ctx}
        className="leading-relaxed break-words whitespace-pre-line"
      />
    </article>
  );
}

/** tel: from the digits alone, mailto: from a plain address; anything else stays text. */
const telHref = (phone: string) => {
  const digits = phone.replace(/[^\d+]/g, '');
  return /^\+?\d{5,15}$/.test(digits) ? `tel:${digits}` : null;
};
const mailHref = (email: string) =>
  /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+$/.test(email) ? `mailto:${email}` : null;

function Contact({ ctx }: { ctx: Ctx }) {
  const { contact } = ctx.site;
  const { words } = ctx;
  const map = contact.mapUrl ? safeHref(contact.mapUrl) : null;
  const tel = contact.phone ? telHref(contact.phone) : null;
  const mail = contact.email ? mailHref(contact.email) : null;
  const rows: { label: string; value: ReactNode }[] = [];
  if (contact.address) {
    rows.push({
      label: words.address,
      value: <Bi text={contact.address} ctx={ctx} className="whitespace-pre-line" />,
    });
  }
  if (contact.phone) {
    rows.push({
      label: words.phone,
      value: tel ? (
        <a href={tel} className="text-link inline-flex min-h-11 items-center underline" dir="ltr">
          {contact.phone}
        </a>
      ) : (
        <span dir="ltr">{contact.phone}</span>
      ),
    });
  }
  if (contact.email) {
    rows.push({
      label: words.email,
      value: mail ? (
        <a href={mail} className="text-link inline-flex min-h-11 items-center break-all underline">
          {contact.email}
        </a>
      ) : (
        <span className="break-all">{contact.email}</span>
      ),
    });
  }
  if (rows.length === 0 && !map) return null;
  return (
    <section className="bg-card flex max-w-3xl flex-col gap-3 rounded-lg border p-4">
      <dl className="grid gap-x-4 gap-y-2 @lg:grid-cols-[auto_1fr]">
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="text-muted-foreground font-medium @lg:flex @lg:min-h-11 @lg:items-center">
              {r.label}
            </dt>
            <dd className="flex min-h-11 items-center break-words">{r.value}</dd>
          </div>
        ))}
      </dl>
      {map && (
        <a
          href={map}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-link inline-flex min-h-11 w-fit items-center font-medium underline underline-offset-4"
        >
          {words.map}
        </a>
      )}
    </section>
  );
}

function ApplyBox({ ctx }: { ctx: Ctx }) {
  const path = ctx.site.admissionPath;
  if (!/^\/apply\/[a-z0-9-]+$/.test(path)) return null;
  return (
    <section className="bg-primary-soft flex max-w-3xl flex-col items-start gap-3 rounded-lg p-5">
      <a
        href={path}
        className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex min-h-11 items-center rounded-md px-5 font-semibold"
        data-testid="website-apply"
      >
        {ctx.words.applyOnline}
      </a>
      <p className="text-sm">{ctx.words.applyHint}</p>
    </section>
  );
}

function NotFound({ ctx }: { ctx: Ctx }) {
  const { Link } = ctx.parts;
  return (
    <div className="flex flex-col items-start gap-3">
      <h1 className="text-2xl font-bold">{ctx.words.notFound}</h1>
      <Link
        href={ctx.parts.href('')}
        className="text-link inline-flex min-h-11 items-center underline"
      >
        {ctx.words.home}
      </Link>
    </div>
  );
}

function Footer({ ctx }: { ctx: Ctx }) {
  const { contact } = ctx.site;
  const { words } = ctx;
  const social = contact.social
    .map((s) => ({ ...s, href: safeHref(s.url) }))
    .filter((s): s is typeof s & { href: string } => s.href !== null);
  return (
    <footer className="bg-muted mt-8 border-t">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-6 text-sm @3xl:flex-row @3xl:items-start @3xl:justify-between @3xl:px-8">
        <div className="flex min-w-0 flex-col gap-1">
          <Bi as="p" text={ctx.site.institute.name} ctx={ctx} className="font-semibold" />
          {contact.address && (
            <Bi
              as="p"
              text={contact.address}
              ctx={ctx}
              className="text-muted-foreground break-words whitespace-pre-line"
            />
          )}
          {contact.phone && (
            <p className="text-muted-foreground" dir="ltr">
              {contact.phone}
            </p>
          )}
        </div>
        {social.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="font-medium">{words.follow}</p>
            <ul className="flex flex-wrap gap-x-3">
              {social.map((s) => (
                <li key={s.network}>
                  <a
                    href={s.href}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="text-link inline-flex min-h-11 items-center underline underline-offset-4"
                  >
                    {words.social[s.network]}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </footer>
  );
}
