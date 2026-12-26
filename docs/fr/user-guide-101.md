[English](../en/user-guide-101.md) | [简体中文](../zh-CN/user-guide-101.md) | **Français** | [Русский](../ru/user-guide-101.md) | [日本語](../ja/user-guide-101.md) | [한국어](../ko/user-guide-101.md)

# Guide de démarrage rapide Wheelbarrow (`v1.0.0` · Édition débutant)

> Vous ne voulez taper aucune commande ? Passez directement au **Guide de prompts copier-coller sans CLI** dans [README.fr.md](../../README.fr.md).  
> Chaque commande ci-dessous **correspond strictement au véritable code source `v1.0.0` (`wheelbarrowforall`)**, avec la commande CLI courte **`wheelbarrow`** (alias en 2 lettres **`wb`**).  
> Remarque : `v1.0.0` utilise la **compression sans perte Brotli q6 par défaut** (trajectoires `.jsonl.br` + `blobs/*.br` + déduplication `tool_catalogs` + consolidation `sync_events` + checkpointing SQLite WAL automatique). Le démarrage de MCP compacte automatiquement les anciennes données non compressées et inclut une ventilation **Disk Storage** dans le rapport quotidien de 22:00. **13 outils MCP `wheelbarrow_*`** sont inclus (dont `wheelbarrow_compact`).

---

## 1. Comprendre le principe en 30 secondes

Voyez Wheelbarrow comme un **assistant d'étude automatique 100 % local** (il n'envoie jamais rien dans le cloud) :
- Continuez à coder normalement avec **Antigravity / Codex CLI / Claude Code** — écrire du code, corriger des bugs, lancer des tests.
- Wheelbarrow collecte vos sessions locales (ou surveille en direct avec `watch` pour prendre des snapshots isolés), masque les secrets/PII, virtualise les chemins locaux, supprime les chaînes de pensée (CoT), résout les retours en arrière dans les transcriptions (rewinds) et élague en option les boucles mortes.
- L'export produit **4 fichiers prêts à l'emploi** : l'archive maître nettoyée, les exercices SFT, les paires de préférences DPO et les fiches de compétences de l'espace de travail.

---

## 2. Configuration en trois étapes (Node.js >= 22.5)

### Étape 1 : Installer / compiler et initialiser

Installez **`wheelbarrowforall`** globalement directement depuis GitHub ou compilez depuis les sources (sous Windows PowerShell, `.\wheelbarrow.cmd` fonctionne même lorsque `npm.ps1` est bloqué par la politique d'exécution ; sinon utilisez `& 'C:\Program Files\nodejs\npm.cmd'`) :

```powershell
# Option 1: One-line global install from prebuilt GitHub Release tarball (recommended, no git/build needed)
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz
wheelbarrow init

# Option 2: Build from source (zero runtime dependencies)
npm install
npm run build
.\wheelbarrow.cmd init
```

> **Précision honnête** : `wheelbarrow init` crée uniquement le répertoire de données sans démarrer de processus en arrière-plan. Répertoires de données par défaut : `%LOCALAPPDATA%\wheelbarrow` (Windows) et `~/.local/share/wheelbarrow` (macOS/Linux). Si un ancien répertoire `%LOCALAPPDATA%\trajectory-harvester` existe, `wheelbarrow status` le signale et reste compatible avec `HARVESTER_DATA_DIR` et le fichier `harvester.db` existant. Pour activer le watcher d'arrière-plan et le rapport quotidien de 22:00 en une étape, exécutez `wheelbarrow setup --host dsh --workspace .` (l'étape 3 affiche les commandes exactes de désactivation : `wheelbarrow daemon stop` / `wheelbarrow daemon uninstall` / `wheelbarrow schedule off` / `wheelbarrow pause --for 2h`).

### Étape 2 : Connecter votre hôte de modèle local (Harness A)

```powershell
# Interactive selector (1–6)
wheelbarrow connect

# Or pass the host directly (add --dry-run first to preview safely)
wheelbarrow connect --host dsh --dry-run
wheelbarrow connect --host antigravity
wheelbarrow connect --host opencode
wheelbarrow connect --host codex
```

Chaque hôte utilise son véritable format de configuration natif (**en créant une sauvegarde `.bak` avant toute écriture**) :
- **DSH** : détecte automatiquement `~/.dsh/profiles/desktop/cordis.patch.yml` ou `web/cordis.patch.yml` (surchargeable via `--dsh-profile`), et ajoute de façon idempotente la config stdio `@deepseek-ai/dsh-mcp-client`.
- **OpenCode** : fusionne dans `~/.config/opencode/opencode.json` (tableau de commandes `mcp.*.type: "local"`).
- **Codex CLI** : mise à jour ligne par ligne (upsert) dans `~/.codex/config.toml` (`[mcp_servers.wheelbarrow]` et `.env`).
- **Antigravity / Claude Code / Cursor** : fusionne dans `mcpServers` et installe `SKILL.md` (lorsque `--workspace .` est passé, DSH / OpenCode / Codex écrivent également `.agents/skills/wheelbarrow/SKILL.md`).

> **Garde-fou de sécurité** : si une configuration JSON existante contient des commentaires ou des virgules finales (JSONC), `connect` **refuse de l'écraser** afin qu'aucune autre entrée MCP ne soit perdue. Dans ce cas, copiez manuellement l'extrait affiché par `--dry-run`.

### Étape 3 (Optionnelle) : Activer le proxy local / collecteur OTel (Chemin B)

Capturez les catalogues d'outils complets et les métriques de temps pour **Codex CLI / Aider / Claude Code (mode API)** :

```powershell
# Preview/write config (Codex backs up .bak before safely updating [otel])
wheelbarrow proxy enable codex --dry-run

# Start loopback-only proxy + OTLP collector (127.0.0.1 only; scrubbed into SQLite)
wheelbarrow proxy start --upstream https://api.openai.com --port 18432 --otel-port 4318
```

- Les passerelles avec préfixes de chemin (par ex. `https://proxy.example.com/openai/v1`) conservent intact leur préfixe `/openai/v1`.
- Des tampons circulaires bornés en mémoire évitent les fuites mémoire ; les charges utiles compressées trop volumineuses ignorent le décodage plutôt que de stocker des octets illisibles ; les mots personnalisés de `redact-words.txt` sont masqués dès l'ingestion.

---

## 3. Utilisation quotidienne

### Mode A : Snapshots en direct pendant que vous travaillez (recommandé pour les paires DPO)

```powershell
wheelbarrow watch --workspace .
```

Enregistre `T0` (début) → `T_step` (chaque sauvegarde) → `T_agent_end` (après 10s d'inactivité + synchronisation sérialisée) → `T_human_final` (après `git commit`, en calculant les diffs des corrections humaines post-agent et les paires DPO).
- Les tâches consécutives s'ancrent sur le snapshot de fin de la tâche précédente sans mélanger les modifications antérieures.
- Appuyer sur `Ctrl+C` termine proprement toute synchronisation en cours avant de fermer SQLite.

### Mode B : Synchronisation et export après session

```powershell
# 1. Pull the past 24h of local logs
wheelbarrow sync --workspace . --since 24h

# Force re-parse ignoring saved cursors
wheelbarrow sync --workspace . --since 7d --force

# 2. List captured sessions (--verified for passing/committed, --include-private to include private)
wheelbarrow list --workspace .

# 3. Inspect one scrubbed trajectory
wheelbarrow inspect <trajectory_id> --json

# 4. Export all 4 tracks (defaults to <dataDir>/exports/<timestamp>/; optional --gzip & --trim-shell-logs)
wheelbarrow export --workspace . --profile dsh --out ./exports/latest --gzip
```

### Mode C : Tout contrôler via MCP dans Harness A (13 outils)

Une fois monté, **MCP active automatiquement la synchronisation locale périodique toutes les 5 minutes, la compaction Brotli sans perte au démarrage et le vérificateur intégré du rapport quotidien à 22:00** sans modifier aucune tâche système (`scope: "in_process"` active/désactive le rapport automatique) :

| Outil | Rôle |
| :--- | :--- |
| `wheelbarrow_status` | Version, backend de snapshots (`git` / `native-cas`), stats de stockage disque, état pause/daemon/schedule/`mcpRuntime`, santé des adaptateurs |
| `wheelbarrow_sync` | Synchronisation incrémentale ou forcée (`force: true`) + corrélation de snapshots |
| `wheelbarrow_list` | Lister les sessions, étiquettes de statut et `repo_license` (`onlyVerified`, `includePrivate`) |
| `wheelbarrow_inspect` | Résumé nettoyé compact + `includeSteps: true` paginé en option |
| `wheelbarrow_mark` | Étiqueter une trajectoire comme `private` ou `exportable` |
| `wheelbarrow_privacy` | Ignorer/réactiver/lister les espaces de travail, pause/reprise temporisée, ajouter/supprimer/lister des mots à masquer personnalisés (`redact-words.txt`) |
| `wheelbarrow_export` | Export 4 pistes (`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`) |
| `wheelbarrow_report` | Générer `<dataDir>/reports/YYYY-MM-DD.md` (avec ventilation Disk Storage) |
| `wheelbarrow_schedule` | Activer/désactiver/inspecter le rapport local quotidien de 22:00 (`scope: "in_process" \| "os"` ; lanceur `.vbs` silencieux sous Windows) |
| `wheelbarrow_daemon` | Démarrer/arrêter/installer/désinstaller/inspecter le démon watcher d'arrière-plan (`dryRun`) |
| `wheelbarrow_compact` | Compacter sans perte le stockage local (Brotli q6, dédup des catalogues, suppression des anciens fichiers stream, checkpoint WAL) |
| `wheelbarrow_purge` | Supprimer les données anciennes ou d'un espace de travail (aperçu dry-run sécurisé sauf si `confirm: true`) |
| `wheelbarrow_profile_init` | Générer un squelette `TargetProfile` YAML personnalisé dans `<dataDir>/profiles/` (inscriptible) |

Pour exécuter MCP via Streamable HTTP sur loopback (vérification `Origin`, limite de 5 MiB) :

```powershell
wheelbarrow-mcp --http --port 18433
```

---

## 4. Autres commandes pratiques

```powershell
# Capture a manual snapshot
wheelbarrow snapshot --workspace . --phase T0

# Direct import of a standard ATIF v2.0 JSONL file (no adapter needed)
wheelbarrow ingest --atif ./my-session.atif.jsonl --workspace .

# Show proxy environment variable hints for Codex / Claude Code / Aider
wheelbarrow proxy env claude-code

# Scaffold a custom TargetProfile in writable <dataDir>/profiles/
wheelbarrow profile init my-agent --shell bash

# Trigger lossless compaction and space cleanup manually
wheelbarrow compact
```

---

## 5. Contrôles de confidentialité par liste noire à 3 couches

| Scénario | Commande |
| :--- | :--- |
| Garder un projet (et tous ses sous-répertoires) confidentiel | `wheelbarrow ignore . --marker` (écrit dans la liste noire + `.wheelbarrow-private`) |
| Réactiver la capture pour un projet | `wheelbarrow unignore .` |
| Lister les espaces de travail ignorés | `wheelbarrow ignored` |
| Mettre en pause temporairement la capture (reprise auto) | `wheelbarrow pause --for 2h` |
| Reprendre plus tôt | `wheelbarrow resume` |
| Masquer une trajectoire (conservé entre les resynchronisations) | `wheelbarrow mark <id> --private` (restaurer avec `--exportable`) |
| Examiner les trajectoires une par une avant l'export | `wheelbarrow export --workspace . --review` |
| Ajouter/supprimer/lister des mots d'entreprise ou client personnalisés | `wheelbarrow redact add "SecretClient"` / `remove "SecretClient"` / `list` |
| Purger un espace de travail + blobs/catalogues/snapshots orphelins | `wheelbarrow purge --workspace .` |
| Purger les données vieilles de plus de 30 jours + GC | `wheelbarrow purge --older-than 30d` |

> **Protection contre les fuites** : même lors de l'export d'un sous-ensemble (`--review`), les paires DPO préexistantes appartenant à des trajectoires exclues ou `private` ne sont **jamais** fusionnées dans `dpo.jsonl`.

---

## 6. Comprendre les 4 pistes d'export

| Fichier | Signification simple | Comment l'utiliser |
| :--- | :--- | :--- |
| **`cleaned.atif.jsonl`** | **Archive maître** nettoyée, sans CoT, aux chemins virtualisés | Conserver à long terme ; recompiler pour n'importe quel futur harness sans recapturer |
| **`sft.jsonl`** | **Jeu d'exercices** traduit (OpenAI par défaut, ou `--sft-format sharegpt`) | Entraîner avec LLaMA-Factory / Unsloth / Axolotl en utilisant le **masquage de perte assistant uniquement** (`assistant-only loss masking`) |
| **`dpo.jsonl`** | **Paires de préférences** (`rejected` = diff agent, `chosen` = diff final commité) | Générées strictement à partir des modifications humaines objectives par défaut ; `USER_CANCELED` n'est jamais pénalisé automatiquement |
| **`skills/<project>/SKILL.md`** | **Fiche de compétences par espace de travail** | Déposer directement dans le répertoire `skills/` de votre agent — aucun GPU requis |

Astuces d'export :
- Exporte par défaut uniquement les trajectoires vérifiées/commitées ; ajoutez `--include-unverified` pour tout inclure.
- Élague par défaut les boucles mortes déterministes ; ajoutez `--no-prune-loops` pour les conserver.
- Ajoutez `--gzip` pour écrire des fichiers `.jsonl.gz` prêts pour l'entraînement, directement lisibles par HuggingFace / LLaMA-Factory.
- Ajoutez `--trim-shell-logs` pour tronquer uniquement les sorties shell verbeuses tout en conservant le code source `read_file` / `edit_file` 100 % sans perte.
- Les paires négatives expérimentales exigent explicitement `--dpo-include-loops` ou `--dpo-include-interrupts`.

---

## 7. FAQ

**Q1 : J'ai oublié de lancer `watch` avant de coder. Est-ce perdu ?**  
Tant qu'Antigravity / Codex / Claude Code conserve encore les journaux de session locaux, exécutez `wheelbarrow sync --workspace . --since 7d` pour les récupérer. Sans snapshots `T0/T_agent_end`, Roundtrip signale `SKIPPED_NO_SNAPSHOT` et ignore les paires DPO de corrections humaines.

**Q2 : Est-ce que ça touche à mon dossier `.git/` ? Les noms de fichiers Unicode et les globs gitignore `**` sont-ils sûrs ?**  
Ça ne touche jamais au `.git/` de votre dépôt. Les snapshots restent isolés dans `<dataDir>/shadows/` (avec bascule automatique vers le `native-cas` pur Node si `git` est absent). Les chemins avec caractères Unicode/espaces et les globstars `**` sont pris en charge ; `.env`, `*.pem`, `*.key`, etc. sont ignorés de force ; les sessions de questions-réponses sans édition restent `UNCOMMITTED`.

**Q3 : Une ancienne version a laissé des lignes partielles dans SQLite. Comment corriger cela ?**  
Passez à **`v1.0.0`** et lancez un `sync` normal (ou `wheelbarrow_sync`). Les lignes incohérentes où `step_count != COUNT(steps)` déclenchent automatiquement une resynchronisation d'auto-réparation en contournant les curseurs. Vous pouvez aussi passer `--force` / `force: true`.

**Q4 : Les retours en arrière (rewinds) ou nouvelles tentatives d'Antigravity provoquent-ils des erreurs `UNIQUE constraint` ?**  
Non. `resolveTranscriptRewinds()` et `normalizeStepIndices()` conservent la dernière branche et émettent des indices denses uniques `0..N-1`.

**Q5 : Le masquage des secrets est-il infaillible à 100 % ?**  
**Aucun nettoyeur automatisé n'est infaillible à 100 %** (défense au mieux). Le masquage et la virtualisation des chemins (y compris les séquences échappées JSON `\\`) s'exécutent avant l'écriture des blobs >16 KiB, avec troncature sûre en UTF-8, ainsi qu'une analyse d'alerte rouge avant export (`COMPLIANCE_BLOCKED`). Vérifiez toujours avec `inspect` ou `export --review` avant de publier des jeux de données.

**Q6 : Si je clique sur Annuler en cours de route, Wheelbarrow le traite-t-il comme une erreur de l'IA ?**  
Non. Il enregistre factuellement `USER_CANCELED` et l'exclut par défaut des exemples négatifs DPO.

**Q7 : Comment prendre en charge un tout nouvel agent de code local plus tard ?**  
Exécutez `wheelbarrow profile init my-agent`, modifiez le mapping YAML dans `<dataDir>/profiles/` (inscriptible ; supporte les commentaires `#` sensibles aux guillemets, une indentation cohérente ou JSON), puis relancez `wheelbarrow export --profile my-agent`.
