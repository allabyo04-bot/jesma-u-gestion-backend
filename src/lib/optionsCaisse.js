// Options de caisse activables par un administrateur (interrupteurs, éteintes par défaut).
//  - REMISE_POURCENT_ACTIVE : la caisse propose de saisir une remise en pourcentage.
//  - FRAIS_PAIEMENT_ACTIF   : la caisse propose d'ajouter des frais (1 % par défaut) sur la part
//                             payée par paiement mobile ou carte bancaire.
const prisma = require('./prisma');

const MODES_AVEC_FRAIS = ['Moov Money', 'MTN Money', 'Orange Money', 'Wave', 'DJAMO', 'Carte bancaire'];

async function lire(cle) {
  const r = await prisma.reglageApp.findUnique({ where: { cle } });
  return r ? r.valeur : null;
}

async function ecrire(cle, valeur) {
  await prisma.reglageApp.upsert({
    where: { cle },
    update: { valeur: String(valeur) },
    create: { cle, valeur: String(valeur) },
  });
}

async function lireOptionsCaisse() {
  const [rp, fp, taux] = await Promise.all([
    lire('REMISE_POURCENT_ACTIVE'), lire('FRAIS_PAIEMENT_ACTIF'), lire('FRAIS_PAIEMENT_TAUX'),
  ]);
  const t = Number(taux);
  return {
    remisePourcent: rp === 'true',
    fraisPaiement: fp === 'true',
    tauxFraisPaiement: Number.isFinite(t) && t > 0 && t <= 10 ? t : 1,
  };
}

async function ecrireOptionsCaisse({ remisePourcent, fraisPaiement, tauxFraisPaiement }) {
  if (remisePourcent !== undefined) await ecrire('REMISE_POURCENT_ACTIVE', remisePourcent ? 'true' : 'false');
  if (fraisPaiement !== undefined) await ecrire('FRAIS_PAIEMENT_ACTIF', fraisPaiement ? 'true' : 'false');
  if (tauxFraisPaiement !== undefined) {
    const t = Number(tauxFraisPaiement);
    if (!Number.isFinite(t) || t <= 0 || t > 10) throw new Error('Le taux des frais doit être compris entre 0 et 10 %.');
    await ecrire('FRAIS_PAIEMENT_TAUX', t);
  }
}

// Frais calculés côté serveur (jamais pris tels quels depuis l'écran) : taux × part payée par
// paiement mobile / carte, arrondi au franc. 0 si l'option est éteinte.
async function calculerFraisPaiement(paiements) {
  const opt = await lireOptionsCaisse();
  if (!opt.fraisPaiement) return 0;
  const base = (paiements || [])
    .filter((p) => MODES_AVEC_FRAIS.includes(p.mode))
    .reduce((s, p) => s + Number(p.montant || 0), 0);
  return Math.round((base * opt.tauxFraisPaiement) / 100);
}

// Propriétaire des interrupteurs : tant qu'il n'est pas défini, tout administrateur peut les modifier ;
// une fois défini (bouton « Me réserver ces interrupteurs »), seul ce compte le peut.
async function lireProprietaire() {
  return (await lire('OPTIONS_CAISSE_PROPRIETAIRE')) || null;
}

async function definirProprietaire(nomUtilisateur) {
  await ecrire('OPTIONS_CAISSE_PROPRIETAIRE', nomUtilisateur);
}

module.exports = { lireProprietaire, definirProprietaire, MODES_AVEC_FRAIS, lireOptionsCaisse, ecrireOptionsCaisse, calculerFraisPaiement };
