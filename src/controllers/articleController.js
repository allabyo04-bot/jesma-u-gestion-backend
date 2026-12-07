const cloudinary = require('../../config/cloudinary');
const prisma = require('../lib/prisma');
const { genererCodeBarreInterne } = require('../utils/barcode');
const { genererSvgEAN13 } = require('../utils/ean13');
const { genererSvgCode128 } = require('../utils/code128');
const { enregistrerActivite } = require('../lib/journal');
const { appliquerMouvementStock } = require('../lib/stock');

// GET /api/articles?familleId=&sousFamilleId=&enStock=true&q=&prix=
async function listerArticles(req, res) {
  const { familleId, sousFamilleId, enStock, q, prix } = req.query;

  const where = { actif: true };
  if (familleId) where.familleId = Number(familleId);
  if (sousFamilleId) where.sousFamilleId = Number(sousFamilleId);
  if (enStock === 'true') where.stockActuel = { gt: 0 };
  if (q && q.trim()) where.designation = { contains: q.trim(), mode: 'insensitive' };
  if (prix !== undefined && prix !== '' && !Number.isNaN(Number(prix))) where.prixVente = Number(prix);

  const articles = await prisma.article.findMany({
    where,
    include: { famille: true, sousFamille: true, photos: { orderBy: { ordre: 'asc' } } },
    orderBy: { designation: 'asc' },
  });
  res.json(articles);
}

// GET /api/articles/recherche?q=...&lieuId=...
async function rechercherArticle(req, res) {
  const q = (req.query.q || '').trim();
  const lieuId = req.query.lieuId ? Number(req.query.lieuId) : null;
  if (!q) return res.status(400).json({ error: 'Paramètre de recherche "q" requis.' });

  async function ajouterStockLieu(articles) {
    if (!lieuId) return articles;
    const ids = articles.map((a) => a.id);
    const stocks = await prisma.stockEmplacement.findMany({
      where: { lieuId, articleId: { in: ids } },
    });
    const parArticle = Object.fromEntries(stocks.map((s) => [s.articleId, s.quantite]));
    return articles.map((a) => ({ ...a, stockLieu: parArticle[a.id] ?? 0 }));
  }

  const inclurePhotos = { photos: { orderBy: { ordre: 'asc' } } };
  let article = await prisma.article.findFirst({ where: { codeBarre: q, actif: true }, include: inclurePhotos });
  if (!article) {
    article = await prisma.article.findFirst({ where: { codeInterne: q, actif: true }, include: inclurePhotos });
  }
  if (!article) {
    article = await prisma.article.findFirst({ where: { reference: { equals: q, mode: 'insensitive' }, actif: true }, include: inclurePhotos });
  }
  if (article) {
    const [resultat] = await ajouterStockLieu([article]);
    return res.json({ mode: 'exact', resultats: [resultat] });
  }

  const resultats = await prisma.article.findMany({
    where: {
      actif: true,
      OR: [
        { designation: { contains: q, mode: 'insensitive' } },
        { reference: { contains: q, mode: 'insensitive' } },
      ],
    },
    take: 20,
    orderBy: { designation: 'asc' },
  });
  const resultatsAvecStock = await ajouterStockLieu(resultats);
  res.json({ mode: 'recherche', resultats: resultatsAvecStock });
}

// POST /api/articles
// Famille et sous-famille sont désormais obligatoires. La référence n'est plus saisie
// à la main : elle est générée automatiquement à partir du code de la sous-famille
// (ex: "ANDT" + numéro suivant = "ANDT06"), de façon atomique pour éviter les doublons
// si deux créations arrivent en même temps.
async function creerArticle(req, res) {
  const {
    codeBarre, codeInterne, designation,
    familleId, sousFamilleId, prixAchat, prixVente, seuilAlerte, description,
  } = req.body;

  if (!designation || !familleId || !sousFamilleId || prixVente === undefined) {
    return res.status(400).json({ error: 'Désignation, famille, sous-famille et prix de vente sont requis.' });
  }

  try {
    const article = await prisma.$transaction(async (tx) => {
      const sousFamille = await tx.sousFamille.findUnique({ where: { id: Number(sousFamilleId) } });
      if (!sousFamille) throw new Error('Sous-famille introuvable.');

      const nouveauNumero = sousFamille.dernierNumero + 1;
      const reference = `${sousFamille.codePrefixe}${String(nouveauNumero).padStart(2, '0')}`;

      await tx.sousFamille.update({
        where: { id: sousFamille.id },
        data: { dernierNumero: nouveauNumero },
      });

      return tx.article.create({
        data: {
          reference,
          codeBarre: codeBarre || null,
          codeInterne: codeInterne || null,
          designation: designation.trim().toUpperCase(),
          familleId: Number(familleId),
          sousFamilleId: Number(sousFamilleId),
          prixAchat: prixAchat || 0,
          prixVente,
          seuilAlerte: seuilAlerte ?? 5,
          description: description && description.trim() ? description.trim() : null,
        },
      });
    });

    res.status(201).json(article);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

// PUT /api/articles/:id
// La référence n'est jamais modifiable ici (elle reste liée à la sous-famille d'origine),
// tout comme le code-barre (géré via "Générer un code-barre").
async function modifierArticle(req, res) {
  const id = Number(req.params.id);
  const {
    designation, familleId, sousFamilleId,
    prixAchat, prixVente, seuilAlerte, actif, description,
  } = req.body;

  const article = await prisma.article.findUnique({ where: { id } });
  if (!article) return res.status(404).json({ error: 'Article introuvable.' });

  if (!designation || !familleId || !sousFamilleId || prixVente === undefined) {
    return res.status(400).json({ error: 'Désignation, famille, sous-famille et prix de vente sont requis.' });
  }

  const nouveauPrixAchat = prixAchat !== undefined ? prixAchat : article.prixAchat;

  const misAJour = await prisma.article.update({
    where: { id },
    data: {
      designation: designation.trim().toUpperCase(),
      familleId: Number(familleId),
      sousFamilleId: Number(sousFamilleId),
      prixAchat: nouveauPrixAchat,
      prixVente,
      seuilAlerte: seuilAlerte ?? article.seuilAlerte,
      actif: actif !== undefined ? actif : article.actif,
      description: description !== undefined ? (description.trim() === '' ? null : description.trim()) : article.description,
    },
  });

  // Journal : uniquement si un des deux prix a réellement changé, pour ne pas polluer
  // le journal avec des modifications qui ne touchent ni prix d'achat ni prix de vente.
  const prixAchatAvant = Number(article.prixAchat);
  const prixVenteAvant = Number(article.prixVente);
  const prixAchatApres = Number(misAJour.prixAchat);
  const prixVenteApres = Number(misAJour.prixVente);

  if (prixAchatAvant !== prixAchatApres || prixVenteAvant !== prixVenteApres) {
    const parties = [];
    if (prixAchatAvant !== prixAchatApres) {
      parties.push(`prix d'achat ${prixAchatAvant.toLocaleString('fr-FR')} F → ${prixAchatApres.toLocaleString('fr-FR')} F`);
    }
    if (prixVenteAvant !== prixVenteApres) {
      parties.push(`prix de vente ${prixVenteAvant.toLocaleString('fr-FR')} F → ${prixVenteApres.toLocaleString('fr-FR')} F`);
    }
    await enregistrerActivite(prisma, {
      type: 'MODIFICATION_PRIX_ARTICLE',
      description: `${article.designation} (${article.reference}) — ${parties.join(', ')}`,
      utilisateurId: req.user.id,
    });
  }

  res.json(misAJour);
}

// POST /api/articles/:id/generer-code-barre
async function genererCodeBarre(req, res) {
  const id = Number(req.params.id);
  const article = await prisma.article.findUnique({ where: { id } });
  if (!article) return res.status(404).json({ error: 'Article introuvable.' });
  if (article.codeBarre) {
    return res.status(400).json({ error: 'Cet article a déjà un code-barres.' });
  }

  const codeBarre = genererCodeBarreInterne(article.id);
  const misAJour = await prisma.article.update({
    where: { id },
    data: { codeBarre, codeBarreGenere: true },
  });

  res.json(misAJour);
}

// GET /api/articles/a-imprimer
async function listerCodesAImprimer(req, res) {
  const articles = await prisma.article.findMany({
    where: { quantiteAImprimer: { gt: 0 }, actif: true },
    orderBy: { designation: 'asc' },
  });
  res.json(articles);
}

// POST /api/articles/a-imprimer/etiquettes   { lignes: [{ articleId, quantite }] }
// Imprime les étiquettes demandées pour les articles listés — que ce soit depuis la
// file d'attente (nouveautés reçues) ou pour n'importe quel article choisi à la
// demande (réimpression). Remet quantiteAImprimer à 0 pour les articles concernés.
async function imprimerEtiquettes(req, res) {
  const { lignes, decalageX, decalageY, format } = req.body;
  if (!Array.isArray(lignes) || lignes.length === 0) {
    return res.status(400).json({ error: 'Aucune étiquette à imprimer.' });
  }

  const ids = lignes.map((l) => Number(l.articleId));
  const articles = await prisma.article.findMany({ where: { id: { in: ids } } });
  const parId = Object.fromEntries(articles.map((a) => [a.id, a]));

  const blocsEtiquettes = [];
  const articlesIgnores = [];
  for (const ligne of lignes) {
    const article = parId[Number(ligne.articleId)];
    if (!article) continue;
    const quantite = Math.max(1, Number(ligne.quantite) || 1);

    let svgCodeBarre = '';
    if (article.codeBarre) {
      try {
        svgCodeBarre = /^\d{13}$/.test(article.codeBarre)
          ? genererSvgEAN13(article.codeBarre)
          : genererSvgCode128(article.codeBarre);
      } catch {
        svgCodeBarre = '';
        if (!articlesIgnores.includes(article.reference)) articlesIgnores.push(article.reference);
      }
    }

    for (let i = 0; i < quantite; i++) {
      blocsEtiquettes.push(`
        <div class="etiquette">
          <div class="designation">${article.designation}</div>
          <div class="prix">${Number(article.prixVente).toLocaleString('fr-FR')} F</div>
          ${svgCodeBarre}
          ${article.codeBarre ? `<div class="code">${article.codeBarre}</div>` : ''}
          <div class="reference">${article.reference}</div>
        </div>
      `);
    }
  }

  await prisma.article.updateMany({
    where: { id: { in: ids } },
    data: { quantiteAImprimer: 0 },
  });

  const html = construireHtmlEtiquettes(blocsEtiquettes.join('\n'), articlesIgnores, blocsEtiquettes.length, decalageX, decalageY, format);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
}

// Format par défaut : rouleau d'étiquettes 38 x 25 mm (imprimante thermique d'étiquettes),
// une étiquette par page. Le format planche A4 (modèle "65") reste disponible avec format = 'A4'.
function construireHtmlEtiquettesRouleau(contenu, articlesIgnores = [], decalageX = 0, decalageY = 0) {
  const messageAlerte = articlesIgnores.length > 0
    ? `alert(${JSON.stringify(`⚠️ Code-barre invalide, imprimé sans visuel code-barre pour : ${articlesIgnores.join(', ')}\\nPense à régénérer leur code-barre.`)});`
    : '';
  const dx = Number(decalageX) || 0;
  const dy = Number(decalageY) || 0;
  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<title>Étiquettes à imprimer - Jesma U</title>
<style>
  @page { size: 38mm 25mm; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; font-family: Arial, sans-serif; }
  .etiquette {
    width: 38mm; height: 25mm; padding: 1.2mm 0.8mm 1.8mm;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    text-align: center; overflow: hidden;
    page-break-after: always; break-after: page;
    position: relative; left: ${dx}mm; top: ${dy}mm;
  }
  .etiquette:last-child { page-break-after: auto; break-after: auto; }
  .designation {
    width: 100%; font-size: 8.5px; font-weight: bold; line-height: 1.05;
    max-height: 2.3em; overflow: hidden; word-break: break-word;
  }
  .prix { width: 100%; font-size: 12px; font-weight: bold; margin-top: 0.3mm; }
  .etiquette svg { width: 34mm; height: 7mm; margin-top: 0.3mm; }
  .code { font-size: 7.5px; letter-spacing: 0.3px; margin-top: 0.2mm; line-height: 1.1; }
  .reference { font-size: 9px; font-weight: bold; letter-spacing: 0.4px; margin-top: 0.2mm; line-height: 1.1; font-family: 'Courier New', monospace; }
</style>
</head>
<body>
  ${contenu || '<p>Aucune étiquette en attente.</p>'}
  <script>${messageAlerte} window.print();</script>
</body>
</html>`;
}

function construireHtmlEtiquettes(contenu, articlesIgnores = [], nbEtiquettes = 0, decalageX = 0, decalageY = 0, format = 'ROULEAU') {
  if (format !== 'A4') return construireHtmlEtiquettesRouleau(contenu, articlesIgnores, decalageX, decalageY);

  const messageAlerte = articlesIgnores.length > 0
    ? `alert(${JSON.stringify(`⚠️ Code-barre invalide, imprimé sans visuel code-barre pour : ${articlesIgnores.join(', ')}\\nPense à régénérer leur code-barre.`)});`
    : '';

  // Décalage de calibrage (mm), à ajuster une fois par imprimante/lot de planches
  // — aucune imprimante ne peut réellement imprimer à 0mm du bord, ce réglage
  // compense l'écart réel constaté à l'usage plutôt que de le deviner en code.
  const dx = Number(decalageX) || 0;
  const dy = Number(decalageY) || 0;

  // Planche A4 autocollante, modèle "65" (42 x 22,8 mm, 5 colonnes x 13 lignes =
  // 65 étiquettes/page — 5x42mm = 210mm, exactement la largeur d'une A4).
  // Complète les cases vides sur la dernière page pour que la grille reste
  // correctement alignée même si le nombre d'étiquettes n'est pas un multiple de 65.
  const casesVides = nbEtiquettes > 0 ? (65 - (nbEtiquettes % 65)) % 65 : 0;
  const contenuComplet = contenu + '<div class="etiquette etiquette-vide"></div>'.repeat(casesVides);

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<title>Étiquettes à imprimer - Jesma U</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body { font-family: Arial, sans-serif; margin: 0; }
  .planche {
    width: 210mm;
    display: grid;
    grid-template-columns: repeat(5, 42mm);
    grid-auto-rows: 22.8mm;
    page-break-after: always;
    break-after: page;
    margin-top: ${dy}mm;
    margin-left: ${dx}mm;
  }
  .planche:last-child { page-break-after: auto; break-after: auto; }
  .etiquette {
    width: 42mm; height: 22.8mm; padding: 1mm 1.2mm;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    text-align: center; overflow: hidden;
  }
  .designation {
    width: 100%; font-size: 8.5px; font-weight: bold; line-height: 1.1;
    white-space: nowrap; overflow: hidden; text-overflow: clip;
  }
  .prix { width: 100%; font-size: 10px; font-weight: bold; margin-top: 0.5mm; }
  .etiquette svg { width: 34mm; height: 7mm; margin-top: 0.4mm; }
  .code { font-size: 6.5px; letter-spacing: 0.2px; margin-top: 0.2mm; }
  .reference { font-size: 7.5px; font-weight: bold; letter-spacing: 0.3px; margin-top: 0.3mm; font-family: 'Courier New', monospace; }
</style>
</head>
<body>
  <div class="planche">${contenuComplet || '<p>Aucune étiquette en attente.</p>'}</div>
  <script>${messageAlerte} window.print();</script>
</body>
</html>`;
}

// POST /api/articles/:id/photo
// Ajoute une photo à la galerie de l'article (n'écrase plus les photos existantes).
// La toute première photo ajoutée devient automatiquement la photo principale.
async function uploaderPhoto(req, res) {
  const id = Number(req.params.id);
  const article = await prisma.article.findUnique({ where: { id } });
  if (!article) return res.status(404).json({ error: 'Article introuvable.' });

  if (!req.file) {
    return res.status(400).json({ error: 'Aucune image reçue.' });
  }

  try {
    const resultat = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: 'jesma-u/articles', resource_type: 'image' },
        (error, result) => (error ? reject(error) : resolve(result)),
      );
      stream.end(req.file.buffer);
    });

    const nombrePhotosExistantes = await prisma.photoArticle.count({ where: { articleId: id } });
    const estPremierePhoto = nombrePhotosExistantes === 0;

    await prisma.photoArticle.create({
      data: {
        articleId: id,
        url: resultat.secure_url,
        ordre: nombrePhotosExistantes,
        estPrincipale: estPremierePhoto,
      },
    });

    const misAJour = await prisma.article.update({
      where: { id },
      data: estPremierePhoto ? { photoUrl: resultat.secure_url } : {},
      include: { photos: { orderBy: { ordre: 'asc' } } },
    });

    res.json(misAJour);
  } catch (err) {
    res.status(500).json({ error: "Échec de l'upload de la photo." });
  }
}

// DELETE /api/articles/:id/photos/:photoId
async function supprimerPhoto(req, res) {
  const id = Number(req.params.id);
  const photoId = Number(req.params.photoId);

  const photo = await prisma.photoArticle.findUnique({ where: { id: photoId } });
  if (!photo || photo.articleId !== id) {
    return res.status(404).json({ error: 'Photo introuvable pour cet article.' });
  }

  await prisma.photoArticle.delete({ where: { id: photoId } });

  let article;
  if (photo.estPrincipale) {
    const suivante = await prisma.photoArticle.findFirst({
      where: { articleId: id },
      orderBy: { ordre: 'asc' },
    });
    if (suivante) {
      await prisma.photoArticle.update({ where: { id: suivante.id }, data: { estPrincipale: true } });
    }
    article = await prisma.article.update({
      where: { id },
      data: { photoUrl: suivante ? suivante.url : null },
      include: { photos: { orderBy: { ordre: 'asc' } } },
    });
  } else {
    article = await prisma.article.findUnique({
      where: { id },
      include: { photos: { orderBy: { ordre: 'asc' } } },
    });
  }

  res.json(article);
}

// PUT /api/articles/:id/photos/:photoId/principale
async function definirPhotoPrincipale(req, res) {
  const id = Number(req.params.id);
  const photoId = Number(req.params.photoId);

  const photo = await prisma.photoArticle.findUnique({ where: { id: photoId } });
  if (!photo || photo.articleId !== id) {
    return res.status(404).json({ error: 'Photo introuvable pour cet article.' });
  }

  await prisma.photoArticle.updateMany({ where: { articleId: id }, data: { estPrincipale: false } });
  await prisma.photoArticle.update({ where: { id: photoId }, data: { estPrincipale: true } });

  const article = await prisma.article.update({
    where: { id },
    data: { photoUrl: photo.url },
    include: { photos: { orderBy: { ordre: 'asc' } } },
  });

  res.json(article);
}

// PUT /api/articles/deplacer-groupe   { articleIds: [1,2,3], sousFamilleId }
// Déplace plusieurs articles d'un coup vers une autre sous-famille (et sa famille,
// automatiquement) — pour corriger un mauvais classement sans rouvrir chaque article.
async function deplacerGroupe(req, res) {
  const { articleIds, sousFamilleId } = req.body;
  if (!Array.isArray(articleIds) || articleIds.length === 0 || !sousFamilleId) {
    return res.status(400).json({ error: 'articleIds (au moins un) et sousFamilleId sont requis.' });
  }

  const sousFamille = await prisma.sousFamille.findUnique({ where: { id: Number(sousFamilleId) } });
  if (!sousFamille) return res.status(404).json({ error: 'Sous-famille introuvable.' });

  const resultat = await prisma.article.updateMany({
    where: { id: { in: articleIds.map(Number) } },
    data: { sousFamilleId: sousFamille.id, familleId: sousFamille.familleId },
  });

  res.json({ deplaces: resultat.count });
}

// POST /api/articles/:id/corriger-stock   { lieuId, quantiteReelle }
// Correction rapide pour un seul article (contrairement à l'inventaire Excel,
// pensé pour tout le catalogue). Calcule l'écart avec le stock actuel et
// applique un mouvement de type Correction, comme le fait l'inventaire Excel.
async function corrigerStockArticle(req, res) {
  const articleId = Number(req.params.id);
  const { lieuId, quantiteReelle } = req.body;

  if (!lieuId || quantiteReelle === undefined || quantiteReelle === null || Number(quantiteReelle) < 0) {
    return res.status(400).json({ error: 'Lieu et quantité réelle (≥ 0) sont requis.' });
  }

  const article = await prisma.article.findUnique({ where: { id: articleId } });
  if (!article) return res.status(404).json({ error: 'Article introuvable.' });

  const stockEmplacement = await prisma.stockEmplacement.findUnique({
    where: { articleId_lieuId: { articleId, lieuId: Number(lieuId) } },
  });
  const stockActuel = stockEmplacement ? stockEmplacement.quantite : 0;
  const delta = Number(quantiteReelle) - stockActuel;

  if (delta === 0) {
    return res.json({ ok: true, message: 'Aucun écart — quantité déjà correcte.', stockActuel });
  }

  await prisma.$transaction(async (tx) => {
    await appliquerMouvementStock(tx, {
      articleId, lieuId: Number(lieuId), delta, type: 'CORRECTION_INVENTAIRE',
      utilisateurId: req.user.id,
      notes: `Correction rapide (1 article) : ${stockActuel} → ${quantiteReelle}`,
    });
  });

  res.json({ ok: true, ancienStock: stockActuel, nouveauStock: Number(quantiteReelle), ecart: delta });
}

// GET /api/articles/:id/stock-par-lieu
async function stockParLieu(req, res) {
  const articleId = Number(req.params.id);
  const stocks = await prisma.stockEmplacement.findMany({
    where: { articleId },
    include: { lieu: { select: { id: true, nom: true } } },
  });
  res.json(stocks.map((s) => ({ lieuId: s.lieuId, lieuNom: s.lieu.nom, quantite: s.quantite })));
}

module.exports = {
  listerArticles,
  rechercherArticle,
  creerArticle,
  modifierArticle,
  genererCodeBarre,
  listerCodesAImprimer,
  imprimerEtiquettes,
  uploaderPhoto,
  supprimerPhoto,
  definirPhotoPrincipale,
  deplacerGroupe,
  corrigerStockArticle,
  stockParLieu,
};
