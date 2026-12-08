/** Current identity is derived from source bytes, never a title or an ingestion-specific ID.
 * Historical page rows remain addressable; every current reader and compiler uses this projection.
 */
export const researchWikiSourceIdentitySchema = `
CREATE VIEW research_wiki_source_identity AS
WITH sources AS MATERIALIZED (
 SELECT p.id AS page_id,p.project_id,p.source_document_id,p.rowid AS ordinal,
  d.source_hash AS document_hash,f.source_hash AS file_hash,
  d.id AS document_id,d.library_item_id,d.status AS document_status,d.current_parse_id,d.active_parse_id,
  f.status AS file_status,
  (SELECT k.id FROM research_knowledge_documents k
   WHERE p.kind='source' AND
    (json_extract(k.metadata_json,'$.documentId')=p.source_document_id
     OR json_extract(k.metadata_json,'$.fileId')=p.source_document_id OR k.id=p.source_document_id)
    AND json_type(k.metadata_json,'$.parseId')='text'
    AND (k.project_id=p.project_id OR (k.project_id IS NULL AND EXISTS
      (SELECT 1 FROM research_library_projects l WHERE l.item_id=k.source_id AND l.project_id=p.project_id)))
   ORDER BY k.rowid DESC LIMIT 1) AS knowledge_id
 FROM research_wiki_pages p
 LEFT JOIN research_documents d ON p.kind='source' AND d.id=p.source_document_id
 LEFT JOIN research_index_files f ON p.kind='source' AND f.id=p.source_document_id AND f.project_id=p.project_id
), identities AS (
 SELECT s.*,COALESCE(NULLIF(document_hash,''),NULLIF(file_hash,''),
  NULLIF(json_extract(k.metadata_json,'$.sourceHash'),'')) AS source_hash,
  CASE WHEN k.id IS NOT NULL
   AND (document_id IS NULL OR (document_status='ready' AND active_parse_id IS NULL
    AND current_parse_id=json_extract(k.metadata_json,'$.parseId')
    AND document_hash=json_extract(k.metadata_json,'$.sourceHash') AND EXISTS
     (SELECT 1 FROM research_library_projects l WHERE l.item_id=library_item_id AND l.project_id=s.project_id)))
   AND (file_status IS NULL OR (file_status<>'missing' AND file_hash=json_extract(k.metadata_json,'$.sourceHash')))
   THEN 0 ELSE 1 END AS unavailable
 FROM sources s LEFT JOIN research_knowledge_documents k ON k.id=s.knowledge_id
)
SELECT page_id,project_id,source_document_id,source_hash,
 first_value(page_id) OVER (PARTITION BY project_id,
  CASE WHEN source_hash IS NULL THEN 'page:'||page_id ELSE 'hash:'||source_hash END
  ORDER BY unavailable,ordinal) AS canonical_page_id
FROM identities;
CREATE VIEW research_wiki_current_pages AS
 SELECT p.* FROM research_wiki_pages p JOIN research_wiki_source_identity i ON i.page_id=p.id
 WHERE i.canonical_page_id=p.id;
CREATE TABLE research_wiki_source_imports (
 page_id TEXT NOT NULL REFERENCES research_wiki_pages(id) ON DELETE CASCADE,
 source_page_id TEXT NOT NULL REFERENCES research_wiki_pages(id) ON DELETE CASCADE,
 section_id TEXT NOT NULL, source_revision INTEGER NOT NULL,
 PRIMARY KEY(page_id,source_page_id,section_id)
);
CREATE TABLE research_wiki_source_routes (
 page_id TEXT PRIMARY KEY REFERENCES research_wiki_pages(id) ON DELETE CASCADE,
 canonical_page_id TEXT NOT NULL REFERENCES research_wiki_pages(id) ON DELETE CASCADE
);
CREATE INDEX research_knowledge_document_identity ON research_knowledge_documents(json_extract(metadata_json,'$.documentId'));
CREATE INDEX research_knowledge_file_identity ON research_knowledge_documents(json_extract(metadata_json,'$.fileId'));
`;
