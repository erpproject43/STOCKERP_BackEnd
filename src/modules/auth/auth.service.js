import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { User, Company, CompanySettings, EmailOutbox } from "../../models/index.js";
import { Invitation } from "../../models/invitation.model.js";
import { env } from "../../config/environment.js";
const INVITE_MS = 72 * 3600 * 1000;
const RESET_MS = 30 * 60 * 1000;const REFRESH_DAYS = 7;
const EMPLOYEE_ROLES = ["Accountant", "Sales", "Warehouse", "Purchase"];

export const httpError = (status, message) => Object.assign(new Error(message), { status });
const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");
const randomToken = () => crypto.randomBytes(32).toString("hex");

function text(value, field, { max = 160, required = true } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) throw httpError(400, `Champ requis : ${field}`);
    return "";
  }
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim())) {
    throw httpError(400, `Champ invalide : ${field}`);
  }
  return value.trim();
}

function emailOf(value) {
  const email = text(value, "email", { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, "Email invalide");
  return email;
}

function passwordOf(value) {
  // bcrypt ignore tout ce qui dépasse 72 octets
  if (typeof value !== "string" || value.length < 8 || Buffer.byteLength(value) > 72) {
    throw httpError(400, "Le mot de passe doit contenir entre 8 et 72 caractères");
  }
  return value;
}

const publicUser = (u) => ({ id: u._id, name: u.name, email: u.email, role: u.role, companyId: u.companyId });

async function assertCompanyActive(companyId) {
  if (!companyId) return; // Admin plateforme
  const company = await Company.findById(companyId).select("status");
  if (company?.status !== "active") throw httpError(403, "Entreprise suspendue");
}

async function issueTokens(user) {
  const accessToken = jwt.sign(
    { sub: String(user._id), v: user.tokenVersion },
    process.env.JWT_SECRET,
    { expiresIn: "15m" },
  );
  const refreshToken = `${user._id}.${randomToken()}`;
  await User.updateOne({ _id: user._id }, {
    refreshTokenHash: sha256(refreshToken),
    refreshTokenExpiresAt: new Date(Date.now() + REFRESH_DAYS * 86400000),
  });
  return { accessToken, refreshToken, user: publicUser(user) };
}

// ---------- Session ----------
export async function login(body) {
  const email = emailOf(body.email);
  const password = passwordOf(body.password);
  const user = await User.findOne({ email }).select("+passwordHash");
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw httpError(401, "Email ou mot de passe incorrect");
  }
  if (!user.active) throw httpError(403, "Compte désactivé");
  await assertCompanyActive(user.companyId);
  return issueTokens(user);
}

export async function refresh(body) {
  const token = text(body.refreshToken, "refreshToken", { max: 200 });
  // consommation atomique : un refresh token ne sert qu'une fois
  const user = await User.findOneAndUpdate(
    { refreshTokenHash: sha256(token), refreshTokenExpiresAt: { $gt: new Date() }, active: true },
    { $unset: { refreshTokenHash: 1, refreshTokenExpiresAt: 1 } },
    { new: true },
  );
  if (!user) throw httpError(401, "Session expirée");
  await assertCompanyActive(user.companyId);
  return issueTokens(user);
}

export async function logout(userId) {
  await User.updateOne({ _id: userId }, {
    $inc: { tokenVersion: 1 },
    $unset: { refreshTokenHash: 1, refreshTokenExpiresAt: 1 },
  });
}

async function expireStale() {
  await Invitation.updateMany({ status: "pending", expiresAt: { $lte: new Date() } }, { status: "expired" });
  await Invitation.updateMany({ status: "revoked" }, { status: "cancelled" });
}
// ---------- Invitations ----------
async function sendInvitationEmail(invitation, token) {
  const link = `${env.CLIENT_URL}/invitation/${token}`;
  await EmailOutbox.create({
    companyId: invitation.companyId,
    recipient: invitation.email,
    subject: "Invitation à rejoindre STOCKERP",
    text: `Vous êtes invité comme ${invitation.role}. Créez votre compte (lien valable 72 h) : ${link}`,
  });
}

export async function invite(actor, body) {
  const email = emailOf(body.email);
  let role;
  let companyId;
  if (actor.role === "Admin") {
    role = "Manager";
    companyId = null;
  } else if (actor.role === "Manager") {
    if (!EMPLOYEE_ROLES.includes(body.role)) {
      throw httpError(400, `Rôle autorisé : ${EMPLOYEE_ROLES.join(", ")}`);
    }
    role = body.role;
    companyId = actor.companyId;
  } else {
    throw httpError(403, "Accès refusé");
  }

  if (await User.exists({ email })) throw httpError(409, "Un compte existe déjà avec cet email");
  await expireStale();

  const token = randomToken();
  let invitation;
  try {
    invitation = await Invitation.create({
      email, role, companyId,
      invitedBy: actor._id,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + INVITE_MS),
    });
  } catch (err) {
    if (err.code === 11000) throw httpError(409, "Une invitation est déjà en attente pour cet email");
    throw err;
  }
  await sendInvitationEmail(invitation, token);
  return { id: invitation._id, email, role, expiresAt: invitation.expiresAt };
}

const scope = (actor) => (actor.role === "Admin" ? { companyId: null } : { companyId: actor.companyId });

export async function listInvitations(actor, query = {}) {
  await expireStale();
  const filter = scope(actor);
  if (["pending", "accepted", "expired", "cancelled"].includes(query.status)) filter.status = query.status;
  return Invitation.find(filter).sort({ createdAt: -1 }).limit(100);
}

export async function revokeInvitation(actor, id) {
  const done = await Invitation.findOneAndUpdate(
    { _id: id, status: { $in: ["pending", "expired"] }, ...scope(actor) },
    { status: "cancelled" },
  );
  if (!done) throw httpError(404, "Invitation introuvable");
}

export async function resendInvitation(actor, id) {
  await expireStale();
  const filter = { _id: id, status: { $in: ["pending", "expired"] }, ...scope(actor) };
  const current = await Invitation.findOne(filter);
  if (!current) throw httpError(404, "Invitation introuvable");
  if (await User.exists({ email: current.email })) throw httpError(409, "Un compte existe déjà avec cet email");

  const token = randomToken();
  let invitation;
  try {
    invitation = await Invitation.findOneAndUpdate(
      filter,
      { status: "pending", tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITE_MS) },
      { new: true },
    );
  } catch (err) {
    if (err.code === 11000) throw httpError(409, "Une autre invitation est déjà en attente pour cet email");
    throw err;
  }
  if (!invitation) throw httpError(404, "Invitation introuvable");
  await sendInvitationEmail(invitation, token);
}

const pendingByToken = (token) => ({
  tokenHash: sha256(String(token)),
  status: "pending",
  expiresAt: { $gt: new Date() },
});

export async function checkInvitation(token) {
  await expireStale();
  const invitation = await Invitation.findOne({ tokenHash: sha256(String(token)) });
  if (!invitation) throw httpError(404, "Lien d'invitation invalide");
  if (invitation.status === "accepted") throw httpError(409, "Cette invitation a déjà été utilisée");
  if (invitation.status === "cancelled") throw httpError(410, "Cette invitation a été annulée");
  if (invitation.status === "expired") throw httpError(410, "Cette invitation a expiré");
  return {
    email: invitation.email,
    role: invitation.role,
    needsCompany: invitation.role === "Manager" && !invitation.companyId,
  };
}

export async function acceptInvitation(token, body) {
  const preview = await checkInvitation(token);
  const name = text(body.name, "name", { max: 120 });
  const phone = text(body.phone, "phone", { max: 30, required: false });
  const password = passwordOf(body.password);
  const companyData = preview.needsCompany && {
    name: text(body.company?.name, "company.name"),
    taxId: text(body.company?.taxId, "company.taxId", { required: false }),
    address: text(body.company?.address, "company.address", { max: 300, required: false }),
    phone: text(body.company?.phone, "company.phone", { max: 30, required: false }),
  };
  const passwordHash = await bcrypt.hash(password, 12);

  // réservation atomique : empêche deux acceptations simultanées
  const invitation = await Invitation.findOneAndUpdate(
    pendingByToken(token),
    { status: "accepted", acceptedAt: new Date() },
    { new: true },
  );
  if (!invitation) throw httpError(404, "Invitation invalide ou expirée");

  let company;
  try {
    let { companyId } = invitation;
    if (companyData) {
      company = await Company.create(companyData);
      companyId = company._id;
      await CompanySettings.create({ companyId });
    } else {
      await assertCompanyActive(companyId);
    }
    // email et rôle viennent de l'invitation, jamais du body
    const user = await User.create({
      companyId, name, phone, passwordHash,
      email: invitation.email,
      role: invitation.role,
      emailVerifiedAt: new Date(),
    });
    if (company) await Invitation.updateOne({ _id: invitation._id }, { companyId });
    return issueTokens(user);
  } catch (err) {
    if (company) {
      await Promise.all([
        CompanySettings.deleteOne({ companyId: company._id }),
        Company.deleteOne({ _id: company._id }),
      ]);
    }
    await Invitation.updateOne({ _id: invitation._id }, { status: "pending", $unset: { acceptedAt: 1 } });
    if (err.code === 11000) throw httpError(409, "Un compte existe déjà avec cet email");
    throw err;
  }
}

// ---------- Mot de passe ----------
export async function forgotPassword(body) {
  const user = await User.findOne({ email: emailOf(body.email), active: true });
  if (!user) return; // ne pas révéler si l'email existe
  const token = randomToken();
  await User.updateOne({ _id: user._id }, {
    passwordResetHash: sha256(token),
    passwordResetExpiresAt: new Date(Date.now() + RESET_MS),
  });
  await EmailOutbox.create({
    companyId: user.companyId,
    recipient: user.email,
    subject: "Réinitialisation du mot de passe",
text: `Lien valable 30 minutes : ${env.CLIENT_URL}/reset-password?token=${token}&email=${encodeURIComponent(user.email)}`,  });
}

export async function resetPassword(body) {
  const token = text(body.token, "token", { max: 100 });
  const passwordHash = await bcrypt.hash(passwordOf(body.password), 12);
  const user = await User.findOneAndUpdate(
    { passwordResetHash: sha256(token), passwordResetExpiresAt: { $gt: new Date() } },
    {
      passwordHash,
      $inc: { tokenVersion: 1 },
      $unset: { passwordResetHash: 1, passwordResetExpiresAt: 1, refreshTokenHash: 1, refreshTokenExpiresAt: 1 },
    },
  );
  if (!user) throw httpError(400, "Lien invalide ou expiré");
}
