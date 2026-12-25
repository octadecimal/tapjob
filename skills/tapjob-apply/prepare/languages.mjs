// The words of somebody.mjs and parts.mjs in the other languages of employers in
// North America and Western Europe: Spanish, French, German, Portuguese, Italian
// and Dutch. All without accents. A form in any other language has none of its own:
// a part it cannot read that asks for a name, on a form without an email or a
// résumé, is asked.

// Only ever somebody around the applicant.
export const CERTAIN_ABROAD = [
  /\b(en caso de|em caso de|in caso di|en cas d) (una |un )?(emergenc|emergenz|urgence)\w*/,
  /\b(contact|contacts|contactos?|contatos?|contatt[oi]|telefonos?|telefones?) (d|de|di|da|para|per|em) (una |uma )?(emergenc|emergenz|urgence)\w*/,
  /\b(personas?|pessoas?|persona|persone) (de|di|da|para) (contacto|contato|contatto|contactar)\b|\bpersonnes? a (contacter|prevenir)\b/,
  /^(emergencias?|emergenza|urgence|notfall|noodgeval|noodgevallen)$/,
  /\b(im notfall|notfall(kontakt|person|nummer|telefon)\w*|noodcontact\w*|bij nood\w*|contactperso(on|nen)|kontaktperson(en)?|bezugsperson(en)?|angehorige[rn]?)\b/,
  /\b(referencias?|referenz|referenzen|referenze|referenti|referenties?|referenz(geber|person)\w*)\b/,
  /\b(ehe(partner|gatte|gattin|mann|frau)\w*|lebenspartner\w*|echtgeno(ot|te)|conyuges?|conjuges?|coniuge|epou(x|se)|espos[oa]|beneficiari[oa]s?|beneficiaires?|begunstigter?|avalistas?|burge|testigos?|testemunhas?|temoins?|zeugen?|getuigen?)\b/,
];
// The number of a job.
export const NOBODY_ABROAD = [
  /\b(numero|num|nr|n|no|codigo|code|cod) (de |da )?(la )?referenc\w+/g,
  /\breferenc\w+ (de|da|del|du) (la |l |el )?(vacante|oferta|puesto|empleo|trabajo|vaga|offre|poste|annonce|emploi)\b/g,
  /\b(referencia|referenz)( [a-z]{1,3}){0,2} \S*\d{3}\S*/g,
];
// Somebody too, but jobs and employers are called that as well.
export const OFTEN_ABROAD = 'pareja|parceir[oa]|partenaires?|conjointe?s?|mari|marido|marito|moglie|hij[oa]s?|filh[oa]s?|figli[oa]?|figlie|enfants?|kinder|kindes|kinderen|padres?|madres?|pai|mae|pere|mere|vater|mutter|eltern|vader|moeder|ouders?|genitor[ei]'
  + '|herman[oa]s?|irma|irmaos?|freres?|soeurs?|s\u0153urs?|bruder|schwester|broer|zus|fratello|sorella|familiares|famille|familie|amig[oa]s?|tutor|tutores|tuteur|tutrice|vormund|jefe|jefa|chefe|superieur|vorgesetzter?|leidinggevende|parrain';
// How the person of a part knows the applicant.
export const RELATION_ABROAD = new RegExp(['^(grado de )?parentesco\\b', '\\b(relacion|vinculo|relacao|relazione) (con|com) ', '\\b(lien de parente|(lien|relation|parente) avec) ?', '\\bverwandtschafts\\w*', '\\bbeziehung (zu|zum|zur) ', '\\bparentela\\b', '\\brelatie tot ',
  '^(beziehung|relacion|relacao|relazione|relatie|vinculo)$'].join('|'));
// What says nothing about whose part it is.
export const ORDINARY_ABROAD = ('datos personales personal informacion contacto solicitante candidato nombre nombres completo apellido apellidos direccion actual permanente correo electronico telefono movil ciudad firma revision enviar consentimiento solicitud empleo puesto trabajo y la el los las en su sus tu tus mis sobre usted '
  + 'informations personnelles coordonnees donnees nom prenom adresse courriel telephone candidature candidat envoyer et du des votre vos mes complet '
  + 'personliche personlichen angaben daten kontaktdaten anschrift vorname nachname telefon bewerbung bewerber unterschrift datenschutz einwilligung absenden und ihre meine '
  + 'dados pessoais informacoes contato endereco assinatura candidatura nome sobrenome seus '
  + 'dati personali informazioni contatto indirizzo cognome invia domanda tuoi '
  + 'persoonlijke gegevens contactgegevens adres naam voornaam achternaam handtekening sollicitatie verzenden uw jouw').split(' ');
