require('dotenv').config();
const express = require('express');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { Resend } = require('resend');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});
const resend = new Resend(process.env.RESEND_API_KEY);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

const app = express();
app.use(express.json());
app.use(express.static('public'));

const esc = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function shape(r) {
  const c = (r.context && (r.context.custom || r.context)) || {};
  return {
    id: r.public_id,
    image: cloudinary.url(r.public_id, { secure: true, width: 900, crop: 'limit', quality: 'auto', fetch_format: 'auto' }),
    name: c.name || '',
    price: c.price || '',
    sizes: c.sizes || '',
    sold: c.sold === 'true'
  };
}

async function listAll() {
  const res = await cloudinary.search
    .expression('tags=nineteen')
    .sort_by('created_at', 'desc')
    .max_results(100)
    .with_field('context')
    .execute();
  return res.resources.map(shape);
}

function admin(req, res, next) {
  const pw = process.env.ADMIN_PASSWORD;
  if (!pw || req.get('x-admin-password') !== pw) {
    return res.status(401).json({ message: 'Mot de passe incorrect' });
  }
  next();
}

const validId = id => String(id || '').startsWith('nineteen/');

// ---------- Public ----------
app.get('/api/products', async (req, res) => {
  try { res.json(await listAll()); }
  catch (e) { console.error(e); res.status(500).json([]); }
});

app.post('/api/order', async (req, res) => {
  try {
    const { id, name, phone, address } = req.body || {};
    if (!validId(id) || !name || !phone || !address) {
      return res.status(400).json({ message: 'Remplis tous les champs.' });
    }
    if (String(name).length > 100 || String(phone).length > 30 || String(address).length > 300) {
      return res.status(400).json({ message: 'Texte trop long.' });
    }
    const p = shape(await cloudinary.api.resource(id, { context: true }));
    if (p.sold) return res.status(409).json({ message: 'Désolé, cette pièce vient de partir !' });

    // on réserve la pièce tout de suite pour éviter une deuxième commande
    await cloudinary.uploader.add_context('sold=true', [id]);

    const { error } = await resend.emails.send({
      from: 'Nineteen.tn <onboarding@resend.dev>',
      to: process.env.ORDER_EMAIL,
      subject: 'Nouvelle commande : ' + p.name,
      html: `<h2>Nouvelle commande</h2>
        <p><b>Pièce :</b> ${esc(p.name)} (${esc(p.price)} DT)</p>
        <p><img src="${esc(p.image)}" width="260"></p>
        <p><b>Nom :</b> ${esc(name)}</p>
        <p><b>Téléphone :</b> ${esc(phone)}</p>
        <p><b>Adresse :</b> ${esc(address)}</p>
        <p>Paiement à la livraison.</p>`
    });
    if (error) {
      console.error(error);
      await cloudinary.uploader.add_context('sold=false', [id]);
      return res.status(500).json({ message: "Erreur d'envoi, réessaie dans un moment." });
    }
    res.json({ message: 'Merci ! Ta commande est bien reçue, on te contacte pour la livraison.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: 'Erreur, réessaie.' });
  }
});

// ---------- Admin ----------
app.get('/api/admin/products', admin, async (req, res) => {
  try { res.json(await listAll()); }
  catch (e) { console.error(e); res.status(500).json([]); }
});

app.post('/api/admin/products', admin, upload.single('photo'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'Photo manquante' });
    const { name, price, sizes } = req.body;
    if (!name || !price) return res.status(400).json({ message: 'Nom et prix obligatoires' });
    await new Promise((resolve, reject) => {
      cloudinary.uploader.upload_stream(
        {
          folder: 'nineteen',
          tags: ['nineteen'],
          context: { name, price, sizes: String(sizes || '').replace(/\r?\n/g, ' • '), sold: 'false' }
        },
        (err, r) => (err ? reject(err) : resolve(r))
      ).end(req.file.buffer);
    });
    res.json({ message: 'Pièce ajoutée au site' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: 'Erreur pendant l\'envoi de la photo' });
  }
});

app.post('/api/admin/sold', admin, async (req, res) => {
  try {
    const { id, sold } = req.body || {};
    if (!validId(id)) return res.status(400).json({ message: 'id invalide' });
    await cloudinary.uploader.add_context('sold=' + (sold ? 'true' : 'false'), [id]);
    res.json({ message: 'OK' });
  } catch (e) { console.error(e); res.status(500).json({ message: 'Erreur' }); }
});

app.post('/api/admin/delete', admin, async (req, res) => {
  try {
    const { id } = req.body || {};
    if (!validId(id)) return res.status(400).json({ message: 'id invalide' });
    await cloudinary.uploader.destroy(id);
    res.json({ message: 'Supprimée' });
  } catch (e) { console.error(e); res.status(500).json({ message: 'Erreur' }); }
});

app.listen(process.env.PORT || 3000, () => console.log('Nineteen.tn en ligne'));