[English](../en/design-explained-101.md) | [简体中文](../zh-CN/design-explained-101.md) | **Français** | [Русский](../ru/design-explained-101.md) | [日本語](../ja/design-explained-101.md) | [한국어](../ko/design-explained-101.md)

# La conception de Wheelbarrow expliquée (`v1.0.0` · Édition débutant)

> **Comment lire ce document** : si vous êtes à l'aise avec le code de base, les fichiers, les terminaux et Git — mais novice sur MCP, OTLP, ATIF, les Shadow Snapshots, TargetProfile, Roundtrip, SFT, DPO, Loss Masking ou Brotli — **cette présentation est faite pour vous**.  
> Chaque section correspond au véritable code source **`v1.0.0` (`wheelbarrowforall`)**. Pour les prompts de chat sans CLI, voir [README.fr.md](../../README.fr.md) ; pour les étapes CLI, voir [user-guide-101.md](./user-guide-101.md).

---

## 1. Vue d'ensemble : quelle machine avons-nous construite ?

Imaginez que vous embauchiez un **chef étoilé Michelin (modèle puissant, Harness B : Antigravity / Codex CLI / Claude Code)** pendant qu'un **apprenti (petit modèle local, Harness A : DSH / OpenCode, etc.)** observe et apprend.

`wheelbarrow` (`wheelbarrowforall`) n'est pas un simple enregistreur d'écran brut — c'est un **atelier de confection de manuels 100 % local** :
1. Capture le flux de travail du chef, l'environnement, les erreurs et vos modifications finales grâce à une **architecture en oignon à 4 couches**.
2. Masque au mieux les secrets et les PII, détecte les licences des dépôts, virtualise les chemins locaux et supprime les brouillons opaques de chaîne de pensée (CoT).
3. **Évite les suppositions intégrées** (pas de pondération codée en dur `1.5x`, ne transforme jamais votre clic sur Annuler en « erreur »).
4. **Traduit avec précision** les recettes dans la grammaire d'outils de n'importe quel apprenti et **exécute les modifications à sec en mémoire avec 0 appel LLM**.
5. Exporte **4 fichiers prêts à l'emploi** : archive maître, exercices SFT, paires de préférences DPO et fiches de compétences d'espace de travail — avec `setup` en une étape (watcher d'arrière-plan + rapport quotidien à 22:00).

```mermaid
flowchart LR
    B["Chef (Harness B : Antigravity / Codex / Claude Code)"] --> CAP["Capture 3 chemins (A Journaux / B Protocoles / C Snapshots)"]
    CAP --> CORE["Noyau stable (Nettoyage / ATIF v2.0 / Brotli q6 / SQLite WAL)"]
    CORE --> COMP["Traducteur (TargetProfile + Roundtrip 0-LLM)"]
    COMP --> OUT["4 pistes (ATIF / SFT / DPO / SKILL.md)"]
    OUT --> A["N'importe quel apprenti (Harness A : 13 outils MCP / CLI)"]
```

---

## 2. Pourquoi une architecture en oignon plutôt qu'une intégration dans un seul hôte ?

- **Analogie** : installez la caméra et l'établi dans le **couloir partagé**, et non enfermés dans le placard d'un seul apprenti — avec des **composants internes solides comme le roc (inchangés pendant des années)** et des **adaptateurs fins interchangeables à l'extérieur**.
- **Sans cette séparation** :
  1. **Bac à sable des hôtes** : les apprentis sont souvent limités à un seul dossier de projet et ne peuvent pas lire `~/.gemini/antigravity/`, `~/.codex/` ou `~/.claude/`.
  2. **Le verrouillage fournisseur casse vite** : les API de plugins en preview changent constamment ; **MCP (13 outils standards) + `SKILL.md` + CLI** fonctionne avec n'importe quel Harness A.
  3. **Isolation des pannes** : si un fournisseur change son format de journal demain, seul ce fin adaptateur externe échoue — toutes les autres sources et les snapshots du Chemin C continuent de tourner.

---

## 3. Chemins de capture A / B / C

### 3.1 Chemin A : lire le carnet de bord du chef (adaptateurs locaux)
- Lit `transcript_full.jsonl` d'Antigravity, `rollout-*.jsonl` de Codex CLI et `projects/*.jsonl` de Claude Code.
- **Correctifs éprouvés sur le terrain** :
  - Privilégie `transcript_full.jsonl` plutôt que des résumés compacts qui rétrécissent avec le temps.
  - **`resolveTranscriptRewinds()`** : lorsqu'Antigravity réessaie ou revient en arrière, il ajoute des branches aux `step_index` dupliqués. Wheelbarrow écarte les branches écrasées et émet des indices denses uniques `0..N-1` afin que SQLite ne plante jamais.
  - Relie les transcriptions de sous-agents (`invoke_subagent` / `subagents/`) à leur parent.
  - **Curseurs différés et auto-réparation** : les curseurs ne sont validés qu'**après** la réussite de la persistance SQLite ; les anciennes lignes incohérentes (`step_count != COUNT(steps)`) s'auto-réparent dès le `sync` suivant.
  - Découpe proprement les appels d'outils séquentiels de Codex, fusionne les morceaux de streaming de Claude Code par `message.id`, gère `edits` en minuscules de `MultiEdit` et prévient avant le nettoyage des journaux à 30 jours de Claude Code.

### 3.2 Chemin B : le standard téléphonique à protocoles ouverts (proxy loopback + OTLP)
- Pour Codex CLI, Aider et Claude Code (mode API), un proxy loopback `127.0.0.1` + collecteur OTLP capture **tous les schémas d'outils disponibles** (y compris les distracteurs non utilisés), ce qui apprend aux petits modèles *quel* outil choisir.
- Strictement en boucle locale avec protections SSRF, conserve les préfixes de passerelle (`/openai/v1`), limite la mémoire grâce aux tampons circulaires et ignore le décodage des flux compressés tronqués. Pour les canaux propriétaires d'Antigravity, **n'utilise jamais de MITM TLS** — uniquement des catalogues statiques + enrichissement de configuration MCP.

### 3.3 Chemin C : un second carnet de snapshots de poche (Shadow Snapshot double backend)
- Prend des snapshots isolés à `T0` (début), `T_step` (sauvegarde), `T_agent_end` (inactivité) et `T_human_final` (`git commit`) dans `<dataDir>/shadows/` — **sans jamais toucher au `.git/` de votre dépôt**.
- Bascule automatiquement vers `native-cas` en pur Node si `git` n'est pas installé.
- **Automatisation par défaut à deux niveaux** : lancer `wheelbarrow-mcp` active automatiquement **la synchro locale toutes les 5 min + la compaction Brotli au démarrage + le rapport quotidien de 22:00 (avec Disk Storage)** sans modifier les tâches système. Pour conserver la persistance après fermeture de Harness A, utilisez `wheelbarrow setup` (ou `wheelbarrow_daemon` / `wheelbarrow_schedule` via MCP), qui affiche toujours les commandes exactes de désactivation. Les tâches OS Windows utilisent des lanceurs `.vbs` silencieux préservant les répertoires de données personnalisés.
- Les sessions de questions-réponses sans édition restent `UNCOMMITTED`, et les tâches consécutives s'enchaînent proprement sans mélanger les modifications.

---

## 4. Noyau de stockage : ATIF v2.0 + Brotli q6 + SQLite WAL + blobs dédupliqués

- **ATIF v2.0** : une devise interne universelle afin que le nettoyage, la compilation et l'export ne parlent jamais qu'un seul schéma.
- **Pourquoi utiliser Brotli q6 sans perte par défaut au lieu de tronquer le contenu ?**
  - Des mesures réelles sur 266 sessions ont montré que **81 % des octets d'observation provenaient du code source de `read_file`**. Tronquer les observations de code oblige les petits modèles à mémoriser les modifications sans voir les lignes — ce qui encourage les hallucinations !
  - **Brotli q6** compresse le code répétitif sur des fenêtres de plusieurs mégaoctets **sans perte** (3,5 à 5× plus petit, ~0,06 s pour décompresser).
- **Hygiène et déduplication** : les événements de synchro vivent dans la table SQLite `sync_events` (fini les centaines de petits fichiers `stream.atif-e.jsonl`) ; les schémas `candidate_tools` répétés sont dédupliqués dans la table SQLite `tool_catalogs` ; `PRAGMA wal_checkpoint(TRUNCATE)` s'exécute automatiquement après les synchronisations et à la fermeture.
- **Validation avant écriture disque et blobs sûrs en UTF-8** : les transactions SQLite effectuent `COMMIT` **avant** d'écrire `.jsonl.br` de façon atomique. Les charges utiles > 16 KiB sont compressées dans `blobs/sha256/<ab>/<hash>.br` (hachage calculé sur les octets bruts), en reculant sur les frontières UTF-8 multi-octets pour que le texte CJK ne soit jamais corrompu.
- **Export `--gzip` et `--trim-shell-logs`** : HuggingFace/LLaMA-Factory lisent nativement `.jsonl.gz` ; `--trim-shell-logs` tronque **uniquement** les journaux shell bruyants tout en laissant le code source intact.

---

## 5. Nettoyeur à a priori minimal : pourquoi moins de suppositions vaut mieux

Les premières ébauches v1 proposaient des poids codés en dur `1.5x` pour les correctifs après erreur et traitaient `USER_CANCELED` comme un échantillon négatif. L'usage réel a montré que ce sont des hypothèses arbitraires — cliquer sur Annuler peut simplement signifier que vous aviez une meilleure idée ou que vous deviez fermer votre ordinateur portable. Donc **`v1.0.0`** n'enregistre que des faits objectifs et limite l'élagage automatique aux boucles mortes déterministes (optionnel via `--no-prune-loops`).

---

## 6. Traducteur `TargetProfile` et vérification Roundtrip 0-LLM

Différents agents nomment les outils différemment (`edit_file` vs `edit`, `Target`/`Replacement` vs `old_str`/`new_str`). Wheelbarrow normalise tout en **8 primitives canoniques** (`fs.read`, `fs.write`, `fs.edit`, `fs.search_text`, `fs.glob`, `shell.exec`, `web.search`, `agent.delegate`) plus `mcp.call`, puis compile via des tables `TargetProfile` YAML/JSON déclaratives stockées dans `<dataDir>/profiles/` (inscriptible).

Le **Roundtrip 0-LLM** ne nécessite **zéro appel modèle** et **zéro hypothèse de réponse unique** : il rejoue simplement les appels `write`/`edit` **traduits** sur `T0` en mémoire et vérifie si le résultat correspond à `T_agent_end`. Il ignore les appels `is_error: true` afin que les traces précieuses erreur→diagnostic→correctif passent sans encombre. Si une trace échoue au Roundtrip, seule la Piste 1 (`sft.jsonl`) est ignorée — la Piste 2 (`dpo.jsonl`) reste intacte.

---

## 7. Nettoyage, portes de conformité ②/④ et liste noire à 3 couches

- **Nettoyage avant blob et structuré avant export** : les clés, jetons, JWT, URL, e-mails, IP privées et chemins réels (y compris JSON `\\`) sont masqués avant l'enregistrement des blobs. Les exports nettoient les champs de contenu **avant** `JSON.stringify` (sans jamais corrompre les clés JSON ni les SHA Git) et bloquent (`COMPLIANCE_BLOCKED`) en cas de détections à haut risque non résolues.
- **Porte ② (licences)** : détecte automatiquement `package.json` (y compris `SEE LICENSE IN`), `Cargo.toml`, `pyproject.toml`, `LICENSE`/`COPYING` et les doubles expressions SPDX (`MIT OR Apache-2.0`). `--license-policy permissive-only` ne conserve que les dépôts permissifs.
- **Liste noire à 3 couches** : (1) `.wheelbarrow-private` / `ignore . --marker` au niveau espace de travail (remonte les répertoires parents) ; (2) `pause --for 2h` temporisée ; (3) `mark <id> --private` par trajectoire (conservé entre les resynchronisations, fusion DPO par liste d'autorisation uniquement).
- **Écritures sûres des configs hôtes** : sauvegardes `.bak`, upsert TOML idempotent, refus d'écraser JSONC.

---

## 8. Les 4 pistes d'export

1. **`cleaned.atif.jsonl`** : archive maître propre, sans CoT et aux chemins virtualisés.
2. **`sft.jsonl`** : OpenAI `messages` + `tools` (ou ShareGPT). Entraînez avec le **masquage de perte assistant uniquement** (`Assistant-Only Loss Masking`) — évaluez uniquement ce que l'assistant a généré, pas les prompts utilisateur ni les énormes sorties d'outils.
3. **`dpo.jsonl`** : paires objectives de corrections humaines post-agent (`rejected` = diff agent, `chosen` = diff final commité).
4. **`skills/<project>/SKILL.md`** : fiche de commandes vérifiées par espace de travail — bénéfice immédiat, zéro GPU requis.

> **Local Eval Replay** (évaluation comparative automatisée par tests holdout des modèles affinés) est prévu pour la **feuille de route M4** et n'est pas encore inclus dans `v1.0.0`.
