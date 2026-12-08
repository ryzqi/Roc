import {createHash} from 'node:crypto';
import type {Database} from 'better-sqlite3';
import {wikiRevisionSchema, type WikiSection} from '../../../shared/schemas/research-wiki-pages';

const sectionContent = (section: WikiSection): string => JSON.stringify({...section, id: '', status: ''});

/** One current source page, with immutable old page IDs kept for history and citations. */
export class ResearchWikiSourceIdentity {
  constructor(private readonly db: Database) {}

  canonicalId(pageId: string): string {
    return this.db.prepare('SELECT canonical_page_id FROM research_wiki_source_identity WHERE page_id=?')
      .pluck().get(pageId) as string ?? pageId;
  }

  documentIds(pageId: string): string[] {
    return this.db.prepare(`SELECT source_document_id FROM research_wiki_source_identity
      WHERE canonical_page_id=? AND source_document_id IS NOT NULL`).pluck().all(this.canonicalId(pageId)) as string[];
  }

  /** The view is authoritative. This outbox checkpoint only detects pages that become
   * independent again after source replacement, including across a process restart.
   */
  changedRoutes(): string[] {
    return this.db.transaction(() => {
      const changed = this.db.prepare(`SELECT i.page_id,i.canonical_page_id FROM research_wiki_source_identity i
        LEFT JOIN research_wiki_source_routes r ON r.page_id=i.page_id
        WHERE i.source_document_id IS NOT NULL AND (r.page_id IS NULL OR r.canonical_page_id<>i.canonical_page_id)`).all() as
        Array<{page_id: string; canonical_page_id: string}>;
      for (const row of changed) this.db.prepare(`INSERT INTO research_wiki_source_routes VALUES (?,?)
        ON CONFLICT(page_id) DO UPDATE SET canonical_page_id=excluded.canonical_page_id`)
        .run(row.page_id, row.canonical_page_id);
      return [...new Set(changed.map(row => row.canonical_page_id))];
    })();
  }

  /** Called in the publication transaction. Imported prose can subsequently be edited or removed
   * without an old alias resurrecting it. Old revision snapshots are never rewritten.
   */
  inheritSections(pageId: string, current: WikiSection[]): {sections: WikiSection[]; pending: number} {
    const sections = [...current];
    let size = sections.reduce((sum, section) => sum + section.body.length, 0), pending = 0;
    const reserved = Math.max(0, 6 - current.filter(section => section.owner === 'system').length);
    const aliases = this.db.prepare(`SELECT p.id,p.revision,r.snapshot_json FROM research_wiki_source_identity i
      JOIN research_wiki_pages p ON p.id=i.page_id
      JOIN research_wiki_revisions r ON r.page_id=p.id AND r.revision=p.revision
      WHERE i.canonical_page_id=? AND i.page_id<>? ORDER BY p.rowid`).all(pageId, pageId) as
      Array<{id: string; revision: number; snapshot_json: string}>;
    for (const alias of aliases) {
      for (const section of wikiRevisionSchema.parse(JSON.parse(alias.snapshot_json)).sections) {
        if (section.owner === 'system') continue;
        const imported = this.db.prepare(`SELECT source_revision FROM research_wiki_source_imports
          WHERE page_id=? AND source_page_id=? AND section_id=?`).pluck().get(pageId, alias.id, section.id) as number | undefined;
        if (imported !== undefined && imported >= alias.revision) continue;
        if (imported !== undefined) {
          const snapshot = this.db.prepare('SELECT snapshot_json FROM research_wiki_revisions WHERE page_id=? AND revision=?')
            .pluck().get(alias.id, imported) as string;
          const previous = wikiRevisionSchema.parse(JSON.parse(snapshot)).sections.find(saved => saved.id === section.id);
          // Recompiling the alias changes its page revision without changing this note. A later
          // edit or rollback on the canonical page must not resurrect that already imported prose.
          if (previous && sectionContent(previous) === sectionContent(section)) continue;
        }
        // A previously merged section may have a conflict-safe ID. If the canonical source
        // switches and later returns, its prose must not be imported under yet another ID.
        const identical = sections.some(saved => sectionContent(saved) === sectionContent(section));
        if (!identical) {
          // Never let oversized legacy pages break the entire current directory, and never
          // truncate prose. Unimported sections remain in the addressable immutable history.
          if (sections.length + reserved >= 100 || size + section.body.length + reserved * 100 > 100000) {pending++; continue;}
          const id = sections.some(saved => saved.id === section.id)
            ? `merged:${createHash('sha256').update(JSON.stringify([alias.id, section.id, alias.revision])).digest('hex')}` : section.id;
          sections.push({...section, id});
          size += section.body.length;
        }
        this.db.prepare(`INSERT INTO research_wiki_source_imports VALUES (?,?,?,?)
          ON CONFLICT(page_id,source_page_id,section_id) DO UPDATE SET source_revision=excluded.source_revision`)
          .run(pageId, alias.id, section.id, alias.revision);
      }
    }
    return {sections, pending};
  }
}
