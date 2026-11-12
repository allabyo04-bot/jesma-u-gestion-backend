// Règle « coordonnées obligatoires à la caisse » : nom + numéro de téléphone du client à chaque
// vente, sauf dérogation motivée (la vente reste toujours possible, mais elle est notée).
const prisma = require('./prisma');
const { estClientSansFidelite } = require('./fidelite');

const MOTIFS_SANS_COORDONNEES = {
  REFUS: 'Le client refuse de donner ses coordonnées',
  SANS_TELEPHONE: 'Client sans téléphone',
  AUTRE: 'Autre',
};

// Numéro ivoirien à 10 chiffres (préfixes non restreints, pour ne jamais refuser un vrai numéro). Les
// préfixes +225, 00225 et 225, les espaces, points, tirets et parenthèses sont acceptés et retirés.
// Renvoie les 10 chiffres, ou null si le numéro n'est pas valide (un numéro étranger passe par la dérogation).
function normaliserTelephone(brut) {
  if (brut === null || brut === undefined) return null;
  let t = String(brut).replace(/[\s.\-()]/g, '');
  if (t.startsWith('+225')) t = t.slice(4);
  else if (t.startsWith('00225')) t = t.slice(5);
  else if (t.length === 13 && t.startsWith('225')) t = t.slice(3);
  // 10 chiffres commençant par 0 (mobiles) ou 2 (fixes) ; un numéro fait d'un seul chiffre répété est refusé.
  return /^[02]\d{9}$/.test(t) && !/^(\d)\1{9}$/.test(t) ? t : null;
}

// Un client est « identifié » s'il n'est ni le client comptoir ni un compte générique (ex. « Livraison »),
// a un nom, et un téléphone valide.
function clientEstIdentifie(client) {
  return !!client && !estClientSansFidelite(client) && !!String(client.nomComplet || '').trim()
    && normaliserTelephone(client.telephone) !== null;
}

async function coordonneesObligatoires() {
  const r = await prisma.reglageApp.findUnique({ where: { cle: 'COORDONNEES_OBLIGATOIRES' } });
  return r?.valeur === 'true';
}

async function definirCoordonneesObligatoires(valeur) {
  await prisma.reglageApp.upsert({
    where: { cle: 'COORDONNEES_OBLIGATOIRES' },
    update: { valeur: valeur ? 'true' : 'false' },
    create: { cle: 'COORDONNEES_OBLIGATOIRES', valeur: valeur ? 'true' : 'false' },
  });
}

module.exports = {
  MOTIFS_SANS_COORDONNEES, normaliserTelephone, clientEstIdentifie,
  coordonneesObligatoires, definirCoordonneesObligatoires,
};
