# Studley AI Tutor — Dossier maître du projet

**Version :** 1.0  
**Date :** 31 décembre 2026  
**Statut :** Cadrage initial — le dépôt open source principal reste à sélectionner.

## 1. Vision

Créer une plateforme d'apprentissage assistée par IA, inspirée de Studley AI, qui transforme les ressources pédagogiques d'un étudiant en un environnement de révision personnalisé.

La plateforme n'est pas un ERP universitaire ni un LMS complet. Son cœur est un tuteur IA qui aide l'étudiant à comprendre ses cours, combler ses lacunes, réussir ses TP et se préparer aux examens.

**Promesse :** « De débutant à prêt pour l'examen, étape par étape, à partir de tes propres cours. »

## 2. Objectifs

1. Importer facilement les ressources pédagogiques.
2. Classer automatiquement les documents.
3. Construire une base de connaissances exploitable par l'IA.
4. Enseigner progressivement en fonction du niveau de l'étudiant.
5. Générer des outils de révision.
6. Suivre la maîtrise des notions.
7. À terme, récupérer les ressources depuis Moodle si l'établissement autorise l'intégration.

## 3. Modes d'importation

### Option A — Importation manuelle (prioritaire pour le MVP)

Formats envisagés : PDF, DOCX, PPTX, TXT, Markdown et images (avec OCR si disponible). L'étudiant peut déposer plusieurs fichiers.

### Option B — Connexion Moodle (phase ultérieure)

Utiliser uniquement une méthode officiellement autorisée : Moodle Web Services/API, OAuth/SSO ou intégration approuvée par l'établissement. Récupérer uniquement les cours et ressources auxquels l'étudiant a accès.

**Sécurité :** ne jamais demander ni stocker le mot de passe Moodle dans une base de données maison. Ne pas contourner les contrôles d'accès ou les conditions d'utilisation.

## 4. Analyse et organisation des documents

Après importation, le système doit :
1. extraire le texte et les métadonnées ;
2. identifier le type : cours, TP, examen, corrigé, notes ou autre ;
3. suggérer matière, chapitre et année lorsque ces informations sont présentes ;
4. détecter les doublons potentiels ;
5. demander confirmation si la classification est incertaine ;
6. conserver le nom original et la provenance du fichier.

L'IA ne doit pas inventer un professeur, une année, une matière ou un corrigé absent des sources.

## 5. Tuteur IA — fonctionnalité centrale

Le tuteur doit être plus qu'un chatbot PDF. Il doit appliquer une boucle pédagogique :

1. **Diagnostiquer** les prérequis.
2. **Expliquer** une notion à la fois, depuis les bases.
3. **Illustrer** avec des exemples issus du cours ou identifiés comme complémentaires.
4. **Questionner** l'étudiant.
5. **Évaluer** sa réponse et identifier ses erreurs.
6. **Adapter** l'explication et la difficulté.
7. **Faire pratiquer** avec des exercices progressifs.
8. **Valider** la capacité à résoudre un exercice sans aide.
9. **Enregistrer** la maîtrise estimée et planifier une révision.

Règles :
- Donner des indices avant la solution complète lorsque c'est pédagogique.
- Ne pas confondre lecture d'un résumé et maîtrise réelle.
- Citer le fichier et, si possible, la page ou la section.
- Distinguer les informations issues des documents des explications générales.
- Signaler les sources insuffisantes ou contradictoires.
- Ne jamais fabriquer de citation ou de corrigé.

## 6. Fonctionnalités

### MVP

| Fonctionnalité | Priorité |
|---|---|
| Compte et espace personnel | P0 |
| Import de plusieurs fichiers | P0 |
| Extraction et traitement documentaire | P0 |
| Classification cours / TP / examen / corrigé | P0 |
| Organisation par matière et chapitre | P0 |
| Chat IA avec références documentaires | P0 |
| Tuteur progressif avec questions et feedback | P0 |
| Quiz générés depuis les ressources | P0 |
| Flashcards | P1 |
| Suivi de progression | P1 |
| Examens blancs | P1 |

### Deuxième phase

- Tuteur vocal en conversation.
- Plans de révision selon la date d'examen.
- Répétition espacée avancée.
- Import de liens YouTube et de pages Web.
- OCR amélioré pour notes manuscrites.
- Synchronisation Moodle.
- Podcasts générés depuis les cours.
- Visualisations pédagogiques lorsque cela apporte une vraie valeur.

### Hors périmètre initial

ERP universitaire, inscriptions, paiements, notes officielles, gestion administrative, emploi du temps institutionnel complet et application mobile native.

## 7. Parcours étudiant

1. L'étudiant crée son espace.
2. Il importe ses cours, TP et examens.
3. L'IA analyse et classe les documents.
4. L'étudiant confirme ou corrige l'organisation.
5. L'IA propose une structure par matière, chapitre et prérequis.
6. L'étudiant choisit une notion à apprendre.
7. Le tuteur explique, questionne, corrige et adapte les exercices.
8. Les quiz et flashcards renforcent la mémorisation.
9. Le tableau de bord indique les notions maîtrisées et celles à revoir.

## 8. Architecture technique envisagée

Ces choix restent adaptables au dépôt open source retenu.

| Couche | Technologie envisagée |
|---|---|
| Frontend | Next.js, React, TypeScript |
| Interface | Tailwind CSS et shadcn/ui |
| Backend | Python et FastAPI si nécessaire |
| Base de données | PostgreSQL |
| Authentification | Solution éprouvée du projet retenu |
| Stockage | Supabase Storage ou compatible S3 |
| Recherche | Recherche vectorielle et lexicale |
| Vector store | pgvector ou solution existante |
| Extraction PDF | PyMuPDF |
| IA | API d'un modèle de langage |
| Voix | APIs STT/TTS en phase ultérieure |

### Principe RAG

1. Extraire le contenu des documents.
2. Le découper en passages cohérents.
3. Conserver les métadonnées : utilisateur, matière, fichier, page et type.
4. Calculer les embeddings.
5. Indexer les passages.
6. Rechercher les passages pertinents à chaque question.
7. Fournir ces passages au modèle.
8. Générer une réponse avec des références vérifiables.

Les données de chaque étudiant doivent rester isolées.

## 9. Réutilisation open source

L'objectif est de partir d'un projet existant, pas de tout coder à zéro. Les candidats discutés sont :

| Dépôt | Usage envisagé | Décision |
|---|---|---|
| [PageLM](https://github.com/CaviraOSS/pagelm) | Expérience d'étude, quiz, flashcards et contenus | À auditer |
| [DeepTutor](https://github.com/HKUDS/DeepTutor) | Tuteur IA et logique pédagogique | À auditer |
| [AI Study Assistant](https://github.com/YashRai0/ai-study-assistant) | Assistant d'étude et RAG | À auditer |
| [FlashQuiz](https://github.com/dudecrystal/FlashQuiz) | Outils de révision | À auditer |

**Aucun dépôt n'est encore sélectionné comme base officielle.** Les étoiles GitHub et les descriptions ne prouvent pas que les fonctions sont opérationnelles.

### Audit obligatoire

Pour chaque candidat :
- vérifier la licence du dépôt et des dépendances ;
- examiner l'activité, les issues et la documentation ;
- installer et lancer le projet ;
- tester réellement l'import de documents ;
- tester le chat et les citations ;
- tester quiz, flashcards et progression ;
- examiner l'interface responsive ;
- examiner authentification, isolation des données et gestion des secrets ;
- distinguer les fonctions implémentées de celles seulement annoncées ;
- estimer l'effort de personnalisation.

Choisir un dépôt principal. Ne fusionner plusieurs applications que si cela apporte un avantage clair et que les licences le permettent.

## 10. Design et expérience

- Interface moderne, professionnelle et responsive.
- Navigation simple et centrée sur les matières.
- Accès rapide au tuteur.
- Références documentaires visibles.
- Progression compréhensible.
- États de chargement, erreurs et traitements de fichiers soignés.
- Réutiliser le design system du dépôt choisi autant que possible.

## 11. Sécurité et droits

- Ne pas stocker les mots de passe Moodle.
- Utiliser uniquement les intégrations autorisées.
- Isoler les documents et conversations de chaque utilisateur.
- Protéger les fichiers et liens de téléchargement.
- Ne jamais exposer les clés API dans le frontend ou Git.
- Permettre la suppression des documents et données associées.
- Respecter les licences open source et celles des dépendances.
- Vérifier les droits de traitement et de partage des cours, TP et examens.
- Ne pas présenter les documents étudiants comme des documents officiels.
- Ne pas utiliser les documents pour entraîner un modèle sans autorisation et base légale appropriées.

## 12. Feuille de route

### Phase 0 — Audit et sélection
Auditer PageLM, DeepTutor, AI Study Assistant et FlashQuiz ; vérifier licences, installation, fonctionnalités et sécurité ; sélectionner une base principale.

**Livrable :** rapport comparatif et décision documentée.

### Phase 1 — Installation et compréhension
Installer le dépôt, lancer les fonctions existantes, comprendre l'architecture et documenter les flux essentiels.

**Livrable :** application fonctionnelle en local.

### Phase 2 — Personnalisation
Adapter le nom, l'identité visuelle, la navigation, l'importation et les espaces par matière.

**Livrable :** interface cohérente pour le cas d'usage étudiant.

### Phase 3 — Tuteur pédagogique
Connecter le tuteur au corpus, ajouter les références vérifiables, le diagnostic, les exercices, le feedback et le suivi de maîtrise.

**Livrable :** tuteur capable d'enseigner à partir des cours importés.

### Phase 4 — Révision
Valider quiz et flashcards, ajouter les examens blancs et relier les résultats à la progression.

**Livrable :** espace de révision opérationnel.

### Phase 5 — Moodle et voix
Vérifier les services Moodle disponibles et obtenir les autorisations nécessaires. Ajouter la connexion Moodle et le tutorat vocal si le temps et les ressources le permettent.

**Livrable :** intégration autorisée et/ou tuteur vocal.

### Phase 6 — Tests et démonstration
Tester avec un petit corpus autorisé, contrôler la qualité des réponses et citations, la classification, l'isolation des comptes et préparer une démonstration réaliste.

**Livrable :** version démontrable, documentée et testée.

## 13. Critères de réussite du MVP

Un étudiant doit pouvoir :
1. créer son espace ;
2. importer plusieurs documents ;
3. retrouver les documents classés ;
4. poser une question sur un cours ;
5. recevoir une explication fondée sur les sources, avec références ;
6. apprendre une notion par étapes et répondre à des questions ;
7. faire un quiz ou réviser des flashcards ;
8. identifier les notions à retravailler.

La connexion Moodle et le tuteur vocal ne doivent pas bloquer la livraison du MVP.

## 14. Risques

| Risque | Réponse |
|---|---|
| Dépôt incomplet | Audit pratique avant sélection |
| Licence incompatible | Vérification préalable |
| API payante | Estimer les coûts et limiter les usages |
| Hallucinations IA | RAG, citations et tests |
| Mauvaise classification | Confirmation et correction par l'étudiant |
| Moodle inaccessible | Import manuel comme solution principale |
| Périmètre trop large | Protéger le périmètre MVP |

## 15. Décisions encore ouvertes

- Nom définitif du produit.
- Dépôt open source principal.
- Modèle IA et fournisseur.
- Budget API et hébergement.
- Authentification.
- Faisabilité de l'intégration Moodle à l'ISGA.
- Inclusion du tutorat vocal dans le MVP.
- Langues de l'interface et du tuteur.
- Politique de conservation et suppression des documents.

## 16. Prochaine action

Ne pas commencer par développer de nouvelles fonctionnalités. Auditer les quatre dépôts, identifier celui qui possède le plus de fonctions réellement opérationnelles, puis décider ce qu'il faut configurer, personnaliser ou développer.

**Principe directeur :** Réutiliser au maximum. Comprendre le code. Personnaliser intelligemment. Développer uniquement ce qui manque réellement.
