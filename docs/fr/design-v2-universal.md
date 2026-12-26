[English](../en/design-v2-universal.md) | [简体中文](../zh-CN/design-v2-universal.md) | **Français** | [Русский](../ru/design-v2-universal.md) | [日本語](../ja/design-v2-universal.md) | [한국어](../ko/design-v2-universal.md)

# Architecture et spécification d'ingénierie Wheelbarrow v2 (Universelle · `v1.0.0`)

> **Projet** : **Wheelbarrow (小推车)** (npm : **`wheelbarrowforall`**, GitHub : `MUXIAO-27/wheelbarrowforall`, version stable : **`v1.0.0`**)  
> **Évolution** : réarchitecturé à partir de [design-v1-dsh-antigravity.md](../archive/design-v1-dsh-antigravity.md) (archive historique, chinois) autour des principes suivants : **indépendance vis-à-vis des Harness A et B, résilience en couches d'oignon, fidélité à a priori minimal, stockage sans perte Brotli q6 par défaut, confidentialité par liste noire à 3 couches + portes de conformité ②/④, `setup` en une étape + rapport quotidien à 22:00 (avec utilisation du disque), et export sur 4 pistes**.  
> **Statut** : toutes les capacités M1–M3 et fonctionnalités v0.4.0–v1.0.0 — stockage Brotli q6 par défaut (`trajectory.atif.jsonl.br`, `blobs/*.br`), consolidation `sync_events`, déduplication `tool_catalogs`, checkpointing SQLite WAL automatique, auto-compaction au démarrage MCP et `wheelbarrow compact` / `wheelbarrow_compact`, export `--gzip` et `--trim-shell-logs` sécurisé, **13 outils MCP `wheelbarrow_*`** (Stdio + Streamable HTTP avec synchro intégrée 5 min et rapport 22:00), portes de conformité ②/④ et documentation complète en 6 langues — sont **livrées dans `v1.0.0`**. L'invocation automatisée en sous-processus des parseurs communautaires et le M4 Local Eval Replay restent sur la feuille de route.  
> **Remarque** : les vérifications de licences de dépôts s'appliquent strictement aux **dépendances open source embarquées/référencées** (bloquant les clauses non-OSI). Pour la position personnelle de l'auteur et l'histoire du nom du projet, voir [MANIFESTO.md](./MANIFESTO.md) et [NAMESTORY.md](./NAMESTORY.md).

---

## 1. Principes fondamentaux

Comparé à la v1 (couplée aux plugins DSH Cordis et à des pondérations codées en dur `1.5x`), `v1.0.0` impose quatre principes stricts :

1. **Indépendance vis-à-vis des Harness A et B**
   - **Harness A (consommateur)** : jamais verrouillé sur l'API de plugin en preview d'un seul hôte ; se connecte universellement via **`MCP Server (Stdio / Streamable HTTP) + SKILL.md standard + CLI`**.
   - **Réadaptation de cible** : **`TargetProfile`** déclaratif (YAML/JSON + 8 primitives sémantiques canoniques + relais `mcp.call`). `wheelbarrow profile init` écrit les brouillons dans `<dataDir>/profiles/` (inscriptible, avec validation contre la traversée de chemins).
2. **Résilience aux mises à jour en couches d'oignon**
   - **Noyau stable à l'intérieur** : ATIF v2.0 + Brotli q6 + SQLite WAL + stockage de blobs SHA-256 + nettoyage + Shadow Snapshots (`git` / `native-cas`) + protocoles ouverts (proxy HTTP OpenAI/Anthropic, OTLP, MCP).
   - **Adaptateurs fins isolés des pannes à l'extérieur** : les parseurs de journaux propriétaires vivent sur l'anneau le plus externe ; la panne d'un seul adaptateur ne marque que cet adaptateur `status: 'error'` sans affecter les autres sources ni le noyau.
3. **Fidélité à a priori minimal**
   - **Zéro pondération d'échantillonnage codée en dur** (suppression du poids `1.5x` `RECOVERY_FIX` de la v1) ; `USER_CANCELED` n'est jamais pénalisé automatiquement comme échantillon négatif.
   - Wheelbarrow n'enregistre que des faits objectifs : `had_tool_error`, `error_resolved_later`, `user_interrupted`, `final_verifier_status`, `acceptance_status`.
4. **Export sur 4 pistes**
   - Émet toujours la **Piste 0 (`cleaned.atif.jsonl`)** aux côtés de `sft.jsonl`, `dpo.jsonl` et `skills/<slug>/SKILL.md` afin que tout jeu de données puisse être recompilé pour de futures cibles sans recapture.

### 1.1 Architecture en oignon à quatre couches

```mermaid
flowchart TD
    subgraph L3["Couche 3 : Adaptateurs Harness B interchangeables à chaud (anneau volatil)"]
        A1["Niveau 1 : Antigravity / Codex CLI / Claude Code"]
        A2["Niveau 2 Feuille de route : OpenCode / Cline / Gemini CLI / Aider / Windsurf"]
        A3["Pont communautaire : Import ATIF direct + découverte de parseurs MIT"]
    end

    subgraph L1["Couche 1 : Capture universelle à faible maintenance (standards ouverts)"]
        PC["Chemin C : Shadow Snapshot double backend (git / native-cas) + FS Watcher + Env Probe"]
        PB["Chemin B : Proxy inverse HTTP 127.0.0.1 + Collecteur OTLP/HTTP"]
        DI["Ingestion directe : wheelbarrow ingest --atif"]
    end

    subgraph L0["Couche 0 : Noyau stable wheelbarrowforall (zéro dépendance runtime)"]
        CORR["Corrélation de snapshots et normalizeStepIndices"]
        SCRUB["SecretScrubber / PathVirtualizer / Portes de conformité 2 et 4"]
        STORE["ATIF v2.0 + Brotli q6 + SQLite WAL + Blobs dédupliqués"]
        CLN["Nettoyeur à a priori minimal (tags objectifs + élagage optionnel de boucles mortes)"]
    end

    subgraph L2["Couche 2 : Intégration Harness A et compilateur"]
        RET["Compilateur déclaratif TargetProfile (8 primitives + mcp.call)"]
        RT["Vérificateur Roundtrip 0-LLM (rejeu des éditions mappées valides)"]
        IFACE["Serveur MCP (13 outils, Stdio / HTTP) + SKILL.md + CLI"]
        EXP["Export 4 pistes : cleaned.atif / sft / dpo / skills"]
    end

    A1 --> CORR
    A2 --> CORR
    A3 --> CORR
    PC --> CORR
    PB --> CORR
    DI --> CORR

    CORR --> SCRUB
    SCRUB --> STORE
    STORE --> CLN
    CLN --> RET
    RET --> RT
    RT --> EXP
    CLN --> EXP
    EXP --> IFACE
```

---

## 2. Anneau externe : adaptateurs et porte de licence

### 2.1 Adaptateurs de niveau 1 implémentés et feuille de route

| Niveau | Harness B | Statut | Stratégie d'implémentation (`v1.0.0`) |
| :---: | :--- | :---: | :--- |
| **Niveau 1** | **Antigravity** | ✅ Livré | Privilégie `transcript_full.jsonl` (repli sur `transcript.jsonl`) ; détection de réécriture par empreinte d'en-tête et taille ; **`resolveTranscriptRewinds()` fusionne les branches de retour en arrière aux `step_index` dupliqués** en indices denses `0..N-1` en gardant `childRefs.parentStepIndex` aligné ; ignore les lignes `SYSTEM_MESSAGE` intercalées lors de l'appariement d'outils ; le Chemin B se replie sur le catalogue de schémas statique + scan de config MCP (`registry_enrichment`, zéro MITM TLS) ; nettoie uniquement les fichiers `spool/` de l'espace de travail émis |
| **Niveau 1** | **Codex CLI** | ✅ Livré | Parse `rollout-*.jsonl` sous `~/.codex/sessions` et `archived_sessions` ; sépare les appels d'outils séquentiels multi-tours ; préserve l'ordre du texte assistant après outil ; correspondance de sous-répertoires d'espace de travail ; `proxy enable codex` met à jour `[otel]` en toute sécurité (avec `.bak`) |
| **Niveau 1** | **Claude Code** | ✅ Livré | Parse les JSONL de `~/.claude/projects/` ; fusionne les lignes de streaming partageant le même `message.id` ; prend en charge `edits` en minuscules pour `MultiEdit` ; correspondance de sous-répertoires d'espace de travail ; lie `subagents/` ; avertit après 25 jours (avant le nettoyage automatique à 30 jours) |
| **Pont** | **ATIF direct / parseurs communautaires** | ✅ Import / Expérimental | `wheelbarrow ingest --atif <file>` force `strip_cot: true` et normalise `step_index` ; détecte les parseurs MIT dans le `PATH` ; pont par sous-processus sur la feuille de route |
| **Niveau 2** | **Cursor / OpenCode / Cline / Gemini CLI / Aider / Windsurf** | 📋 Feuille de route (Chemin B/C prêt) | Tout outil prenant en charge `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` fonctionne déjà via le proxy Chemin B + snapshots Chemin C |

> **Contrat** : tous les adaptateurs implémentent `SourceAdapter` (`name`, `tier`, `detect()`, `sync()`) et respectent `isWorkspaceExcluded` sans faire avancer les curseurs pour les espaces de travail ignorés ou exclus.

### 2.2 Liste d'autorisation communautaire et porte de licence sans dépendance

| Dépôt / Spécification | Licence | Politique | Notes |
| :--- | :--- | :---: | :--- |
| **`harbor-framework` / ATIF v2.0** | Apache-2.0 | ✅ Adopté | `.atif.jsonl`, aperçu en ligne de 16 KiB + références de blobs SHA-256 |
| **`majiayu000/agent-sessions`** | MIT | ✅ Pont autorisé | Inspiration pour la gestion des fins de fichiers JSONL tronqués |
| **`x0c/seshkit`** | MIT | ✅ Pont autorisé | Parseur externe optionnel |
| **`grapeot/ai_session_export`** | MIT | ✅ Pont autorisé | Parseur externe optionnel |
| **`sybil-solutions/skill-distill`** | MIT | ✅ Inspiration | Modèle d'extraction `SKILL.md` |
| **`Dicklesworthstone/coding_agent_session_search` (CASS)** | MIT + clause non-OSI | ❌ **Bloqué en dur** | Explicitement bloqué dans `community-bridge` et `scripts/check-licenses.ts` |

**Porte de licence CI** : [scripts/check-licenses.ts](../../scripts/check-licenses.ts) sans dépendance (`npm run license-check`) analyse `package.json`, `node_modules/` et les répertoires source selon la liste d'autorisation OSI permissive (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`).

---

## 3. Schéma de données, stockage sans perte et auto-réparation

### 3.1 Schéma `v1.0.0` (`packages/core/src/types.ts`)

```typescript
export interface HarvesterTrajectoryV2 {
  schema_version: 'atif-v2.0+harvester-2.1';
  trajectory_id: string;
  session_id: string;
  started_at: string;
  updated_at: string;
  privacy: 'exportable' | 'private';
  lineage: {
    parent_trajectory_id?: string;
    parent_step_index?: number;
    relation: 'root' | 'subagent' | 'retry' | 'fork';
  };
  provenance: {
    source_harness: string;
    source_harness_version?: string;
    source_model?: string;
    adapter_used: string;
    capture_paths: Array<'A' | 'B' | 'C' | 'DIRECT'>;
    path_b_mode: 'http_proxy' | 'otel' | 'registry_enrichment' | 'none';
    strip_cot: true;
  };
  environment: {
    workspace_id: string;
    workspace_root_virtual: string;      // e.g. /workspace/repo
    workspace_root_real?: string;        // local only; stripped before Track 0 export
    os: string;
    arch: string;
    shell: string;
    git_branch?: string;
    git_head_sha?: string;
    git_dirty_at_start: boolean;
    runtime_versions: Record<string, string>;
    lockfile_hashes: Record<string, string>;
    repo_license?: string;
    repo_license_category?: 'permissive' | 'weak-copyleft' | 'copyleft' | 'proprietary_or_unknown';
  };
  workspace_rules: Array<{ path: string; sha256: string; content_preview: string; blob_ref?: string }>;
  candidate_tools: CandidateToolSchema[];
  candidate_tools_ref?: string;          // on-disk dedup ref into SQLite tool_catalogs
  git_snapshots: {
    t0_tree?: string;
    t_agent_end_tree?: string;
    t_human_final_tree?: string;
    agent_diff_blob?: string;
    human_post_edit_diff_blob?: string;
    final_diff_blob?: string;            // diff(T0, T_human_final), DPO chosen
    overlap_ratio?: number;
    acceptance_status: 'COMMITTED_AS_IS' | 'COMMITTED_WITH_EDITS' | 'REVERTED' | 'ABANDONED' | 'UNCOMMITTED';
  };
  observed_signals: {
    final_verifier_status: 'VERIFIED_PASS' | 'VERIFIED_FAIL' | 'UNVERIFIED';
    had_tool_error: boolean;
    error_resolved_later: boolean;
    user_interrupted: boolean;
    dead_loop_spans: Array<{ start_step: number; end_step: number; reason: string; pruned: boolean }>;
    verification_events: Array<{
      step_index: number;
      category: 'test' | 'lint' | 'typecheck' | 'build';
      command: string;
      exit_code: number;
      error_fingerprint?: string;
    }>;
  };
  steps: HarvesterStepV2[];
  artifacts?: Array<{ path: string; sha256: string; preview: string }>;
  warnings?: string[];
}
```

### 3.2 Règles de nettoyage à a priori minimal

| Signal | Comportement `v1.0.0` |
| :--- | :--- |
| Erreur suivie d'un correctif et d'une vérification réussie | Drapeaux objectifs `had_tool_error: true`, `error_resolved_later: true`, `final_verifier_status: 'VERIFIED_PASS'` ; **aucune pondération par défaut** |
| Événements de contrôle `USER_CANCELED` | Enregistre `control_event: { kind, raw_reason }` et `user_interrupted: true` ; **exclu des négatifs DPO par défaut** |
| Boucles mortes mécaniques | `detectDeadLoops()` signale (1) ≥ 3 appels d'outils identiques consécutifs avec une similarité de jetons ≥ 0,95 et la même empreinte d'erreur, ou (2) une oscillation `A→B→A→B` de `shadow_tree_after` ; `pruneDeadLoops` vaut `true` par défaut |
| Modification humaine avant commit | Calcule `agentDiff`, `humanPostEditDiff`, `finalDiff` et `overlap_ratio` ; les sessions sans édition restent `UNCOMMITTED` |

### 3.3 Fiabilité du stockage, Brotli q6, ordre de validation et auto-réparation

- **Brotli q6 par défaut (zéro CLI)** : les trajectoires sont écrites de façon atomique dans `trajectory.atif.jsonl.br` ; les blobs > 16 KiB sont écrits de façon atomique dans `blobs/sha256/<ab>/<hash>.br` (SHA-256 calculé sur les octets **non compressés**). `readTextAuto()` et `BlobStore.get()` / `has()` lisent de façon transparente les fichiers `.br`, `.gz` et les anciens fichiers non compressés.
- **Élimination de l'encombrement et déduplication** : les événements de synchronisation sont stockés dans la table SQLite `sync_events` (fini la prolifération de `stream.atif-e.jsonl`) ; les schémas `candidate_tools` répétés sont dédupliqués dans la table SQLite `tool_catalogs` et réhydratés automatiquement dans `getTrajectory()`.
- **SQLite WAL + validation avant écriture disque** : `journal_mode = WAL`, `busy_timeout = 5000`, `PRAGMA wal_checkpoint(TRUNCATE)` automatique après chaque synchronisation et à la fermeture. `saveTrajectory()` exécute `normalizeStepIndices()`, valide d'abord la transaction SQLite, puis écrit `.jsonl.br` de façon atomique et supprime les anciens fichiers `.jsonl` / `stream.atif-e.jsonl`.
- **Curseurs différés et auto-réparation** : `syncWorkspace()` met `setCursor()` en mémoire tampon dans `pendingCursors` jusqu'à ce que la persistance réussisse ; `hasInconsistentSessions()` contourne automatiquement les curseurs lorsque `step_count != COUNT(steps)`.
- **Auto-compaction et GC** : le démarrage de MCP exécute séquentiellement `compactStorage()` dès que d'anciens fichiers non compressés ou un WAL > 2 MiB sont détectés (également invocable via `wheelbarrow compact` / `wheelbarrow_compact`). `garbageCollectBlobs()` et `garbageCollectShadowCas()` lisent les trajectoires `.br` via `readTextAuto()` ; `garbageCollectBlobs()` retire l'extension `.br` avant de vérifier les hachages actifs ; `garbageCollectToolCatalogs()` nettoie les catalogues non référencés.
- **Aperçus de blobs sûrs en UTF-8** : recule avant les octets de continuation multi-octets à la frontière de 16 KiB afin que les caractères CJK ne soient jamais coupés.

---

## 4. Détails d'ingénierie de la capture

### 4.1 Chemin C : Shadow Snapshot double backend (`packages/shadow-git`)
- Utilise des variables isolées `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` lorsque `git` est installé (les pathspecs délimités par NUL sur stdin évitent la limite de 32 Ko de Windows ; `ls-tree -z` + `cat-file --batch` par lots gèrent en sécurité les chemins avec caractères Unicode/espaces), sinon bascule sur `native-cas` en pur Node. **Ne touche jamais au `.git/` de l'utilisateur**.
- Prend en charge les règles `.gitignore` globstar `**` et exclut de force `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `.netrc`, `credentials.json`, `*secret*.json`, `.wheelbarrow-private`, `.harvester-private`, ainsi que les binaires (> 5 MiB ignorés).
- `correlateSnapshotsAndEvaluate()` s'ancre sur la dernière ligne de base antérieure et borne `T_human_final` avant le `T_agent_end` suivant.
- `wheelbarrow daemon` découvre automatiquement les espaces de travail actifs, respecte l'arrêt gracieux via `daemon.stop`, utilise des lanceurs Windows `.vbs` silencieux préservant `--data-dir` / `WHEELBARROW_DATA_DIR`, échappe en XML les plists macOS, entoure de guillemets les unités systemd Linux et applique un verrouillage PID mono-instance.

### 4.2 Chemin B : Proxy inverse loopback et collecteur OTLP (`packages/proxy-otel`)
- Écoute strictement sur la boucle locale (`127.0.0.1` / `localhost` / `::1`) ; bloque les attaques SSRF (chemins `//host`, `://`, origines incompatibles).
- Conserve les préfixes de chemin de base de `--upstream` (par ex. `/openai/v1`).
- Gère OpenAI Chat Completions, `/v1/responses`, Anthropic Messages + SSE, la décompression `gzip`/`deflate`/`br` (en ignorant le décodage sur les captures compressées tronquées), les limites de taille de corps et des tampons circulaires bornés (200 proxy / 500 OTLP).

---

## 5. `TargetProfile` déclaratif et Roundtrip 0-LLM

- **8 primitives canoniques + `mcp.call`** : `fs.read`, `fs.write`, `fs.edit`, `fs.search_text`, `fs.glob`, `shell.exec`, `web.search`, `agent.delegate`, plus `mcp.call` (`mcp_name_template` prenant en charge `{{server}}`/`{server}` et `{{tool}}`/`{tool}`).
- **Chargement et parsing** : recherche dans `<dataDir>/profiles/` → répertoire personnalisé → `profiles/` embarqué (`dsh.yaml`, `opencode.yaml`, `antigravity.yaml`). Prend en charge un sous-ensemble YAML avec `#` sensible aux guillemets et JSON. `renderSystemPrompt()` utilise des fonctions de remplacement pour que `$&`/`$$` restent intacts.
- **Roundtrip 0-LLM** : rejoue en mémoire les **`mappedArgs` traduits**, en ignorant les appels `is_error === true` afin que les trajectoires erreur-puis-correctif survivent. Un échec `FAILED` de Roundtrip retire uniquement la Piste 1 (`sft.jsonl`), tout en préservant la Piste 2 (`dpo.jsonl`).

---

## 6. Confidentialité par liste noire à 3 couches et sécurité des configs hôtes

1. **Liste noire d'espaces de travail** : vérification en remontant les dossiers parents pour `ignored_workspaces` ou `.wheelbarrow-private` (rétrocompatible avec `.harvester-private`), sans avancer les curseurs.
2. **Pause globale temporisée** : `wheelbarrow pause --for 2h` reprend automatiquement à expiration.
3. **Confidentialité par trajectoire** : `wheelbarrow mark <id> --private` / `wheelbarrow_mark` persisté dans SQLite et `.jsonl.br` (conservé entre les resynchronisations) ; `export --review` ; fusion DPO sur liste d'autorisation uniquement.
4. **Nettoyage avant blob et structuré avant export** : `SecretScrubber` (secrets + entropie + identifiant chinois validé par calendrier + carte IIN non nul / Luhn + frontières alphanumériques protégeant les SHA Git + `redact-words.txt`) et `PathVirtualizer` (gère JSON `\\`) s'exécutent avant la persistance des blobs. Les exports effectuent un re-nettoyage structuré uniquement sur le contenu avant `JSON.stringify` et bloquent (`COMPLIANCE_BLOCKED`) en cas de résultats à haut risque non résolus (les schémas d'outils statiques ne sont vérifiés que pour les secrets/ID/cartes).
5. **Porte ② — Détection de licence** : `detectRepoLicense()` parse `package.json` (y compris `SEE LICENSE IN <file>`), `Cargo.toml`, `pyproject.toml`, `LICENSE`/`COPYING` et les expressions SPDX `OR`/`AND`/`WITH` — même lors des synchronisations complètes sans `--workspace`.
6. **Écritures sûres des configs hôtes** : sauvegardes `.bak`, échappement YAML à apostrophes simples pour DSH, `upsertTomlSection()` ligne par ligne pour Codex, refus d'écraser JSONC et installation de `.agents/skills/wheelbarrow/SKILL.md` lorsque `--workspace` est fourni.

---

## 7. Outils MCP Harness A et export 4 pistes

### 7.1 13 outils MCP `wheelbarrow_*` (Stdio + Streamable HTTP)
`wheelbarrow-mcp --http` écoute uniquement sur la boucle locale (`GET /healthz`, `POST /mcp`, vérification `Origin`, limite de 5 MiB). Des minuteries intégrées exécutent **synchro locale toutes les 5 min + auto-compaction sans perte au démarrage + rapport quotidien à 22:00** sans aucune modification système (désactivables via `WHEELBARROW_DISABLE_AUTO_SYNC=1`, `WHEELBARROW_DISABLE_AUTO_REPORT=1`, `WHEELBARROW_DISABLE_AUTO_COMPACT=1`).

| Outil | Rôle |
| :--- | :--- |
| `wheelbarrow_status` | Version, répertoire de données, backend, stats `storage`, pause/daemon/schedule/`mcpRuntime`, santé des adaptateurs |
| `wheelbarrow_sync` | `workspacePath?`, `since?`, `sources?`, `force?` — synchro et corrélation de snapshots |
| `wheelbarrow_list` | `workspacePath?`, `onlyVerified?`, `includePrivate?`, `limit?` — sessions et `repo_license` |
| `wheelbarrow_inspect` | `trajectoryId`, `includeSteps?`, `stepStart?`, `stepLimit?` — résumé nettoyé et étapes paginées |
| `wheelbarrow_mark` | `trajectoryId`, `privacy` (`private` \| `exportable`) |
| `wheelbarrow_privacy` | `ignore` / `unignore` / `list_ignored` / `pause` / `resume` / `add_redact_word` / `remove_redact_word` / `list_redact_words` |
| `wheelbarrow_export` | Export 4 pistes (`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`) |
| `wheelbarrow_report` | `date?`, `syncFirst?`, `workspacePath?` — `<dataDir>/reports/YYYY-MM-DD.md` (avec Disk Storage) |
| `wheelbarrow_schedule` | `action` (`status` \| `on` \| `off`), `scope?` (`os` \| `in_process`), `time?`, `dryRun?` |
| `wheelbarrow_daemon` | `action` (`status` \| `start` \| `stop` \| `install` \| `uninstall`), `dryRun?` |
| `wheelbarrow_compact` | Compaction sans perte Brotli q6, dédup des catalogues, nettoyage des streams, checkpoint WAL |
| `wheelbarrow_purge` | `workspacePath?`, `olderThanDays?`, `confirm?` (aperçu dry-run sauf si `confirm: true`) |
| `wheelbarrow_profile_init` | `profileId`, `targetShell?` — brouillon YAML dans `<dataDir>/profiles/` |

**Cibles de `wheelbarrow connect`** :
- `dsh` : détecte automatiquement `~/.dsh/profiles/desktop/cordis.patch.yml` / `web/cordis.patch.yml` (surchargeable par `--dsh-profile`)
- `opencode` : `~/.config/opencode/opencode.json`
- `codex` : `~/.codex/config.toml`
- `antigravity` : `~/.gemini/config/mcp_config.json` (plus `SKILL.md` global)
- `claude-code` : `~/.claude.json`
- `cursor` : `~/.cursor/mcp.json`

### 7.2 Spécification de l'export 4 pistes

| Piste | Fichier | Contenu et valeurs par défaut |
| :---: | :--- | :--- |
| **Piste 0** | `cleaned.atif.jsonl` (opt. `.gz`) | Nettoyé, CoT supprimé, `workspace_root_real` retiré, zéro pondération a priori |
| **Piste 1** | `sft.jsonl` (opt. `.gz`) | OpenAI `messages` + `tools` (ou `--sft-format sharegpt`), `loss_mask_roles: ["assistant"]` |
| **Piste 2** | `dpo.jsonl` (opt. `.gz`) | `HUMAN_POST_EDIT` uniquement par défaut (`rejected = diff(T0, T_agent_end)`, `chosen = diff(T0, T_human_final)`), dédupliqué, filtré par liste d'autorisation |
| **Piste 3** | `skills/<workspace-slug>/SKILL.md` | Commandes vérifiées de test/lint/typecheck/build par espace de travail |

---

## 8. Structure du dépôt et jalons

```text
wheelbarrowforall/
├── packages/
│   ├── core/                 # ATIF v2.0, SQLite WAL, Brotli q6, self-healing, scrubbing, Gates 2 & 4
│   ├── shadow-git/           # Dual-backend Shadow Snapshot (git / native-cas), diff, env-probe, watcher
│   ├── proxy-otel/           # 127.0.0.1 HTTP proxy & OTLP collector
│   ├── retarget/             # YAML/JSON profile loader, compiler, 0-LLM Roundtrip, 4-track exporter
│   └── mcp-cli/              # Engine, CLI, daemon, scheduler, reporter, Stdio/HTTP MCP (13 tools)
├── adapters/
│   ├── antigravity/          # transcript_full.jsonl + rewind resolution + subagents + static catalog
│   ├── codex/                # rollout-*.jsonl + multi-turn split + post-tool ordering
│   ├── claude-code/          # message.id merge + MultiEdit + subagents + 30-day warning
│   └── community-bridge/     # Direct ATIF import + MIT allowlist (blocks CASS)
├── profiles/                 # dsh.yaml / opencode.yaml / antigravity.yaml + catalogs/*.json
├── scripts/                  # clean-dist.mjs / check-licenses.ts / smoke-dist.ts
├── tests/                    # 6 test suites (31 tests)
├── docs/
│   ├── zh-CN/ en/ fr/ ru/ ja/ ko/  # 6-language docs (MANIFESTO / NAMESTORY / 101 / design-v2 / explained)
│   └── archive/              # Historical archive: design-v1-dsh-antigravity.md
├── LICENSE                   # Pure standard MIT License (© 2026 MUXIAO)
├── MANIFESTO.md              # Non-binding author stance
├── NAMESTORY.md              # The 1948 Huaihai Campaign wheelbarrow story
├── README*.md                # 6-language root READMEs
├── wheelbarrow.cmd           # Windows PowerShell launcher
└── package.json              # wheelbarrowforall v1.0.0, 0 runtime deps, engines >= 22.5.0
```

| Jalon | Périmètre | Statut |
| :--- | :--- | :---: |
| **M1 (Noyau + Chemin C)** | `core` + `shadow-git` + liste noire confidentialité + portes ②/④ + stockage sans perte Brotli q6 + porte de licence | ✅ Livré (`v1.0.0`) |
| **M2 (Chemin B + adaptateurs niveau 1)** | `proxy-otel` + Antigravity/Codex/Claude Code + résolution de rewinds + curseurs différés et auto-réparation | ✅ Livré (`v1.0.0`) |
| **M3 (Retarget + Export + MCP + i18n)** | `retarget` + Roundtrip 0-LLM + `--gzip`/`--trim-shell-logs` + MCP 13 outils + `setup`/`daemon`/`schedule`/`report`/`compact` + docs 6 langues | ✅ Livré (`v1.0.0`) |
| **M4 (Améliorations optionnelles)** | Ponts communautaires par sous-processus, adaptateurs niveau 2, Local Eval Replay basé sur des tests réservés (holdout) | 📋 Feuille de route |
