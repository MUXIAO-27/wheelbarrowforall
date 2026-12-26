[English](./README.md) | [简体中文](./README.zh-CN.md) | **Français** | [Русский](./README.ru.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md)

# Wheelbarrow (小推车) — `wheelbarrowforall`

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](./package.json)
[![Version 1.0.0](https://img.shields.io/badge/version-1.0.0-blue.svg)](./CHANGELOG.md)
[![CI](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml/badge.svg)](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml)

**Collecteur de trajectoires d'agents de code local-first et indépendant des harness**, garde-fou de confidentialité et de conformité, réadaptateur **Roundtrip 0-LLM**, **stockage sans perte Brotli q6 par défaut**, rapport quotidien à 22:00 (avec utilisation du disque) et exportateur sur 4 pistes (`cleaned.atif.jsonl` / `sft.jsonl` / `dpo.jsonl` / `skills/*/SKILL.md`, avec options `--gzip` et `--trim-shell-logs` sécurisé).

> **Zéro dépendance à l'exécution** : fonctionne uniquement avec les modules natifs de Node.js (`node:sqlite`, `node:http`, `node:https`, `node:zlib`, `node:crypto`, `node:fs`). `typescript` et `@types/node` sont uniquement des dépendances de développement.  
> **100 % local par défaut** : tout reste sur votre ordinateur. Zéro télémétrie cloud, zéro envoi automatique.  
> **Pourquoi « Wheelbarrow » ?** Lire [NAMESTORY.md](./docs/fr/NAMESTORY.md) · **Position de l'auteur :** [MANIFESTO.md](./docs/fr/MANIFESTO.md) · **Licence juridique :** [MIT License](./LICENSE).

---

## Installation (`wheelbarrowforall`)

```bash
# Installation globale en une ligne depuis l'archive GitHub Release précompilée (sans git ni compilation ; fournit `wheelbarrow`, `wb`, `wheelbarrowforall` et `wheelbarrow-mcp`)
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz

# Ou exécuter directement sans installation globale
npx https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz --help
```

*(Nécessite **Node.js `>= 22.5.0`**. Les anciens répertoires de données `@muxiao/wheelbarrow` et `trajectory-harvester` restent entièrement compatibles.)*

---

## Guide de prompts copier-coller sans CLI (tout contrôler dans le chat)

Vous ne voulez pas toucher au terminal ? Après avoir connecté Wheelbarrow à votre Harness A (DSH, Antigravity, Claude Code, Codex CLI, OpenCode ou Cursor), copiez-collez simplement ces prompts :

| Ce que vous voulez faire | Copiez-collez ceci à votre assistant IA |
| :--- | :--- |
| **Installer et configurer (en une étape)** | `Installe Wheelbarrow globalement (npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz), exécute "wheelbarrow setup --host <your-host> --workspace .", et explique-moi comment désactiver à tout moment le watcher d'arrière-plan et le rapport quotidien de 22:00.` |
| **Vérifier le statut** | `Vérifie le statut de Wheelbarrow : combien de sessions ont été capturées, le watcher d'arrière-plan est-il actif, le rapport quotidien de 22:00 est-il activé et quel espace disque est utilisé ?` |
| **Synchroniser le travail récent** | `Utilise Wheelbarrow pour synchroniser mes trajectoires de code des dernières 24 heures dans cet espace de travail.` |
| **Forcer une resynchronisation complète** | `Lance une synchronisation Wheelbarrow forcée (force: true) pour les 7 derniers jours et affiche les éventuels avertissements.` |
| **Exclure un projet confidentiel** | `Ce projet est confidentiel. Utilise Wheelbarrow pour ignorer cet espace de travail et créer un fichier marqueur .wheelbarrow-private.` |
| **Mettre en pause temporairement** | `Mets Wheelbarrow en pause pendant 2 heures pour que je puisse travailler sur des éléments privés.` |
| **Masquer une trajectoire** | `Marque la trajectoire <trajectory_id> comme privée dans Wheelbarrow afin qu'elle ne soit jamais exportée.` |
| **Ajouter un mot personnalisé à masquer** | `Ajoute "AcmeSecretClient" à la liste personnalisée des mots à masquer de Wheelbarrow.` |
| **Générer le rapport du jour** | `Exécute le rapport quotidien de Wheelbarrow et résume les sessions capturées aujourd'hui, les licences, l'utilisation du disque et l'état de santé des adaptateurs.` |
| **Compacter le stockage local** | `Exécute la compaction sans perte du stockage Wheelbarrow (Brotli q6 + déduplication + nettoyage WAL) et indique-moi combien d'espace a été libéré.` |
| **Activer/désactiver le planning de 22:00** | `Active (ou désactive) le planning local quotidien de rapport de Wheelbarrow à 22:00.` |
| **Export sécurisé (licences permissives uniquement)** | `Exporte uniquement les trajectoires vérifiées et sous licence permissive avec Wheelbarrow pour DSH (utilise gzip: true si des fichiers plus petits sont utiles). Montre-moi d'abord le résumé de conformité.` |
| **Nettoyer les anciennes données en toute sécurité** | `Affiche un aperçu du volume de données Wheelbarrow vieilles de plus de 30 jours. Ne supprime rien tant que je n'ai pas confirmé.` |

---

## Configuration en une étape (CLI)

```bash
# Si installé globalement depuis l'archive GitHub Release :
wheelbarrow setup --host dsh --workspace .

# Or build from source (zero runtime dependencies):
npm install
npm run build
node dist/packages/mcp-cli/src/cli.js setup --host dsh --workspace .

# Windows PowerShell shortcut (from source repo):
.\wheelbarrow.cmd setup --host dsh --workspace .
```

### Transparence de l'étape 3 — Comment arrêter ou désactiver à tout moment

`wheelbarrow setup` affiche **toujours** ces commandes exactes en une ligne (vous pouvez aussi passer `--no-daemon`, `--no-schedule` ou `--dry-run` pendant la configuration) :

```powershell
# Stop the running background watcher right now
wheelbarrow daemon stop

# Remove background watcher login autostart (Task Scheduler / LaunchAgent / systemd --user)
wheelbarrow daemon uninstall

# Turn off the daily 22:00 local report schedule
wheelbarrow schedule off

# Pause all capture temporarily (auto-resumes)
wheelbarrow pause --for 2h
```

> **Remarque** : le simple chargement de `wheelbarrow-mcp` dans n'importe quel Harness A active automatiquement un système intégré et non intrusif de **synchronisation locale de rattrapage toutes les 5 minutes**, de **compaction Brotli sans perte au démarrage** et de **vérificateur local du rapport quotidien à 22:00** (zéro tâche système modifiée, zéro envoi). Exécutez `wheelbarrow setup` / `wheelbarrow schedule on` / `wheelbarrow daemon install` uniquement si vous souhaitez aussi conserver la persistance après la fermeture de Harness A.

---

## Garde-fous de conformité et de confidentialité (Portes ② et ④ + liste noire à 3 couches)

- **Porte ② — Détection de licence du dépôt (`detectRepoLicense`)**
  - Analyse automatiquement `package.json` (y compris `SEE LICENSE IN <file>`), `Cargo.toml`, `pyproject.toml` et les fichiers `LICENSE` / `COPYING` (ainsi que les expressions SPDX `OR`/`AND`/`WITH`) et étiquette chaque session avec son identifiant SPDX et sa catégorie (`permissive` / `weak-copyleft` / `copyleft` / `proprietary_or_unknown`).
  - Exportez avec **`--license-policy permissive-only`** pour n'autoriser que les dépôts open source à licence permissive.
- **Porte ④ — Masquage des PII et mots personnalisés + blocage avant export**
  - Un nettoyeur intégré sans dépendance masque les clés API, les jetons GitHub/AWS/Stripe/Slack/HF/Google, les clés privées, les JWT, l'authentification basique dans les URL, les adresses e-mail (en ignorant `example.com`/noreply), **les identifiants de résident chinois à 18 chiffres validés par calendrier et somme de contrôle GB 11643-1999**, **les cartes de paiement validées par IIN + Luhn**, les numéros de téléphone (les limites alphanumériques protègent les SHA Git), les adresses IPv4 privées RFC1918 (en préservant `127.0.0.1`) et les termes de l'utilisateur issus de `<dataDir>/redact-words.txt` (`wheelbarrow redact add|remove|list`).
  - Exécute un nettoyage structuré avant sérialisation + une analyse d'alerte rouge juste avant l'écriture des exports : les éléments à haut risque non résolus **bloquent l'export** (`COMPLIANCE_BLOCKED`), sauf dérogation explicite avec `--allow-flagged`.
  - Détection non bloquante de scanners CLI optionnels sous licence OSI permissive présents dans le `PATH` : **`gitleaks`** (MIT), **`scancode`** (Apache-2.0) et **`licensee`** (MIT).
- **Confidentialité par liste noire à 3 couches**
  - Remontée des répertoires parents pour `.wheelbarrow-private` (rétrocompatible avec l'ancien `.harvester-private`) / `wheelbarrow ignore . --marker`.
  - Pause globale temporisée (`wheelbarrow pause --for 2h`).
  - Par trajectoire : `wheelbarrow mark <id> --private` (conservé entre les resynchronisations), fusion DPO par liste d'autorisation uniquement et `wheelbarrow export --review` interactif.

---

## Stockage sans perte par défaut (Brotli q6)

Aucun besoin de CLI — Wheelbarrow compresse et nettoie automatiquement :
- **Trajectoires et blobs** : stockés sans perte en **Brotli qualité 6** (`trajectory.atif.jsonl.br`, `blobs/sha256/<ab>/<hash>.br`). Les anciens fichiers non compressés sont lus de manière transparente et **compactés automatiquement** au démarrage de MCP (ou à la demande via `wheelbarrow compact` / `wheelbarrow_compact`).
- **Déduplication et hygiène** : les schémas `candidate_tools` sont dédupliqués dans la table SQLite `tool_catalogs` ; les événements de synchronisation sont stockés dans la table SQLite `sync_events` (éliminant l'accumulation de fichiers `stream.atif-e.jsonl`) ; le WAL SQLite est pointé automatiquement (checkpoint) après chaque synchronisation et à la fermeture.
- **Exports** : ajoutez **`--gzip`** (`gzip: true`) pour obtenir des fichiers `.jsonl.gz` prêts pour l'entraînement, et l'option **`--trim-shell-logs`** (`trimShellLogs: true`) pour tronquer uniquement les sorties shell verbeuses tout en conservant le code source `read_file` / `edit_file` 100 % sans perte.
- **Visibilité** : `wheelbarrow status` et le rapport quotidien de 22:00 affichent tous deux une ventilation **Disk Storage** (total en Mo, nombre de fichiers, compteurs compressés/bruts, taille DB + WAL).

---

## Outils MCP (13 outils)

Exposés par `wheelbarrow-mcp` (Stdio par défaut, ou `--http --port 18433` sur `127.0.0.1` avec validation `Origin` et limite de 5 MiB) :

| Outil | Rôle |
| :--- | :--- |
| `wheelbarrow_status` | Version, répertoire de données, backend de snapshots (`git`/`native-cas`), stats de stockage disque, état pause/daemon/schedule/`mcpRuntime`, compteurs, santé des adaptateurs |
| `wheelbarrow_sync` | Synchronisation incrémentale ou forcée (`force: true`) depuis les journaux de Harness B + corrélation de snapshots |
| `wheelbarrow_list` | Liste des sessions avec étiquettes de statut, `repo_license` et libellés de confidentialité |
| `wheelbarrow_inspect` | Résumé nettoyé + `includeSteps: true` paginé en option |
| `wheelbarrow_mark` | Marquer une trajectoire `private` ou `exportable` |
| `wheelbarrow_privacy` | `ignore`, `unignore`, `list_ignored`, `pause`, `resume`, `add_redact_word`, `remove_redact_word`, `list_redact_words` |
| `wheelbarrow_export` | Export 4 pistes avec `licensePolicy` (Porte ②), blocage PII/mots personnalisés (Porte ④), `gzip` et `trimShellLogs` en option |
| `wheelbarrow_report` | Générer le rapport quotidien `<dataDir>/reports/YYYY-MM-DD.md` (inclut la section Disk Storage) |
| `wheelbarrow_schedule` | Gérer le rapport local quotidien de 22:00 (`status` / `on` / `off`, option `scope: "in_process" \| "os"`, `dryRun`) |
| `wheelbarrow_daemon` | Gérer le démon watcher d'arrière-plan local (`status` / `start` / `stop` / `install` / `uninstall`, `dryRun`) |
| `wheelbarrow_compact` | Compacter sans perte le stockage local (Brotli q6, dédup des catalogues, suppression des anciens fichiers stream, checkpoint WAL) |
| `wheelbarrow_purge` | Supprimer les données anciennes ou d'un espace de travail (aperçu dry-run sécurisé sauf si `confirm: true`) |
| `wheelbarrow_profile_init` | Générer un squelette `TargetProfile` YAML personnalisé dans `<dataDir>/profiles/` (inscriptible) |

---

## Documentation (6 langues) et vérification

```bash
npm run typecheck
npm run build
npm run license-check
npm test
npm run test:dist
npm pack --dry-run
```

| Document | Description |
| :--- | :--- |
| [NAMESTORY.md](./docs/fr/NAMESTORY.md) | Pourquoi « Wheelbarrow » (小推车) ? — L'histoire de la campagne de Huaihai de 1948 ([6 langues](./docs/fr/NAMESTORY.md)) |
| [MANIFESTO.md](./docs/fr/MANIFESTO.md) | Déclaration non contraignante de la position de l'auteur ([6 langues](./docs/fr/MANIFESTO.md)) |
| [docs/fr/user-guide-101.md](./docs/fr/user-guide-101.md) | Guide de démarrage rapide pour débutants (`v1.0.0`) |
| [docs/fr/design-v2-universal.md](./docs/fr/design-v2-universal.md) | Architecture universelle en oignon et spécification d'implémentation (`v1.0.0`) |
| [docs/fr/design-explained-101.md](./docs/fr/design-explained-101.md) | Explication simple de la conception module par module (`v1.0.0`) |

## Rétrocompatibilité (depuis `@muxiao/wheelbarrow` / `trajectory-harvester`)

- Lit à la fois `WHEELBARROW_DATA_DIR` et l'ancienne variable `HARVESTER_DATA_DIR`.
- Respecte à la fois `.wheelbarrow-private` et l'ancien `.harvester-private`.
- Réutilise le fichier `harvester.db` existant dans un répertoire de données si `wheelbarrow.db` n'existe pas encore (et migre automatiquement les nouvelles tables et colonnes en toute sécurité).
- Signale `legacyDataDirDetected` dans `wheelbarrow status` si un ancien répertoire `%LOCALAPPDATA%\trajectory-harvester` existe.

## Usage responsable et non-affiliation

Projet open source indépendant, **non affilié à, non approuvé par et non parrainé par** Google (Antigravity / Gemini), OpenAI (Codex CLI), Anthropic (Claude Code), DeepSeek (DeepSeek Harness / DSH), OpenCode ou Cursor.

## Licence

Ce logiciel est légalement distribué sous la licence standard pure **[MIT License](./LICENSE)** © 2026 MUXIAO. Voir [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).  
Pour la déclaration personnelle non contraignante de l'auteur, voir [MANIFESTO.md](./docs/fr/MANIFESTO.md) ; pour l'histoire du nom du projet, voir [NAMESTORY.md](./docs/fr/NAMESTORY.md).
