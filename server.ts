import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import fs from 'fs';

dotenv.config({ path: '.env.local', override: true });
dotenv.config();
import { createServer as createViteServer } from 'vite';
import nodemailer from 'nodemailer';
import { SeoAiService, SEO_PAGES_DEFINITIONS } from './server/seoAi';
import { createSupabaseServerClient, createSupabaseAdminClient } from './server/supabase';
import {
  validateAdminLoginPayload,
  validateInviteClientPayload,
  validateUuidParam,
  validateSendEmailPayload,
  escapeHtml,
} from './server/validation';
import {
  getAdminSecretPath,
  isBlockedAdminProbePath,
  getClientIp,
  checkAdminLoginBlock,
  recordAdminLoginFailure,
  recordHoneypotTrigger,
  resetAdminLoginFailures,
  logSecurityAudit,
} from './server/security';

async function startServer() {
  const app = express();
  const PORT = 3000;
  const isProduction = process.env.NODE_ENV === 'production';
  const adminSecretPath = getAdminSecretPath();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // En-têtes de sécurité globaux & pare-feu anti-robots / anti-fuite JSON
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    const reqPath = req.path.toLowerCase();

    // Bloquer immédiatement les routes admin prévisibles et sondes de bots (404 neutre)
    if (isBlockedAdminProbePath(reqPath)) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      return res.status(404).type('text/plain').send('404 Not Found');
    }

    // Interdire l'exposition de tout fichier JSON statique
    if (reqPath.endsWith('.json')) {
      return res.status(404).type('text/plain').send('404 Not Found');
    }

    // Empêcher l'indexation des routes API et de la route secrète admin
    if (reqPath.startsWith('/api/') || reqPath === adminSecretPath.toLowerCase()) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    }

    next();
  });

  // Middleware pour parser le JSON avec limite de taille
  app.use(express.json({ limit: '1mb' }));

  // Rejeter proprement les JSON malformés sans exposer de stack trace
  app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, error: 'Payload JSON malformé.' });
    }
    next(err);
  });

  // ==========================================
  // CONFIGURATION SMTP (Service d'envoi d'emails)
  // ==========================================
  function getMailTransporter() {
    const rawHost = (process.env.SMTP_HOST || '').trim();
    const rawPort = (process.env.SMTP_PORT || '').trim();
    const rawUser = (process.env.SMTP_USER || '').trim();
    const rawPass = (process.env.SMTP_PASS || '').trim();

    if (!rawHost || !rawUser || !rawPass) {
      return null;
    }

    const port = parseInt(rawPort || '465', 10);
    const secure = process.env.SMTP_SECURE === 'true' || port === 465;

    return nodemailer.createTransport({
      host: rawHost,
      port,
      secure,
      auth: {
        user: rawUser,
        pass: rawPass,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      tls: {
        rejectUnauthorized: false,
      },
    });
  }

  // Vérifier le statut de la configuration SMTP (Admin uniquement)
  app.get('/api/smtp/status', async (req, res) => {
    const ctx = await verifyAdminRequest(req, res);
    if (!ctx) return;

    const rawHost = (process.env.SMTP_HOST || '').trim();
    const rawUser = (process.env.SMTP_USER || '').trim();
    const rawPass = (process.env.SMTP_PASS || '').trim();
    const isConfigured = Boolean(rawHost && rawUser && rawPass);

    let receiver = (process.env.CONTACT_RECEIVER_EMAIL || rawUser || 'contact@tonssproduction.com').trim();
    if (receiver.includes('tonss-production.com')) {
      receiver = receiver.replace('tonss-production.com', 'tonssproduction.com');
    }

    res.json({
      configured: isConfigured,
      host: rawHost || null,
      port: process.env.SMTP_PORT || (rawHost.includes('spacemail') ? '465' : '587'),
      user: rawUser || null,
      receiver,
      provider: rawHost.includes('spacemail') 
        ? 'Spacemail (Spaceship)' 
        : rawHost.includes('gmail') 
          ? 'Google / Gmail' 
          : 'Custom SMTP',
    });
  });

  // Tester la connexion SMTP (Admin uniquement)
  app.post('/api/smtp/test', async (req, res) => {
    const ctx = await verifyAdminRequest(req, res);
    if (!ctx) return;

    try {
      const transporter = getMailTransporter();
      if (!transporter) {
        return res.status(400).json({
          success: false,
          error: "Configuration SMTP incomplète. Veuillez définir SMTP_HOST, SMTP_USER et SMTP_PASS.",
        });
      }

      await transporter.verify();
      res.json({
        success: true,
        message: "Connexion au serveur SMTP réussie avec succès.",
      });
    } catch (err: any) {
      console.error("Erreur de test SMTP:", err);
      const errMsg = isProduction ? "Échec de connexion au serveur SMTP." : (err.message || "");
      let diagnostic = "";

      if (!isProduction && (errMsg.includes("535") || errMsg.includes("BadCredentials") || errMsg.includes("authentication failed"))) {
        if (process.env.SMTP_HOST?.includes("gmail")) {
          diagnostic = "Erreur d'authentification Gmail (535 BadCredentials). Deux cas fréquents : (1) Votre domaine tonssproduction.com est hébergé sur Spacemail (Spaceship), utilisez SMTP_HOST=mail.spacemail.com et SMTP_PORT=465 avec le mot de passe de votre boîte mail. (2) Si vous utilisez un compte @gmail.com, Google exige un 'Mot de passe d'application' de 16 caractères et non votre mot de passe habituel.";
        } else if (process.env.SMTP_HOST?.includes("spacemail")) {
          diagnostic = "Erreur d'authentification Spacemail. L'adresse email ou le mot de passe de la boîte mail contact@tonssproduction.com est incorrect. Vérifiez le mot de passe de la boîte dans votre console Spaceship / Spacemail.";
        } else {
          diagnostic = "Identifiants SMTP invalides (535). Vérifiez l'adresse email et le mot de passe.";
        }
      } else if (!isProduction && (errMsg.includes("ETIMEDOUT") || errMsg.includes("ECONNREFUSED"))) {
        diagnostic = "Délai d'attente dépassé ou connexion refusée. Vérifiez le port (465 pour SSL ou 587 pour TLS).";
      }

      res.status(500).json({
        success: false,
        error: errMsg,
        diagnostic: diagnostic || undefined,
      });
    }
  });

  // API Envoi d'email de contact (formulaire client)
  app.post('/api/send-email', async (req, res) => {
    const parsed = validateSendEmailPayload(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error,
      });
    }

    const { name, email, phone, service, budget, message } = parsed.data;
    const safeName = escapeHtml(name);
    const safeEmail = escapeHtml(email);
    const safePhone = phone ? escapeHtml(phone) : '';
    const safeService = service ? escapeHtml(service) : '';
    const safeBudget = budget ? escapeHtml(budget) : '';
    const safeMessage = escapeHtml(message);

    const transporter = getMailTransporter();

    // Si le SMTP n'est pas encore renseigné, on valide quand même pour ne pas bloquer l'utilisateur
    if (!transporter) {
      console.warn("⚠️ SMTP non configuré dans l'environnement. Message enregistré sans notification email.");
      return res.json({
        success: true,
        warning: "SMTP_NOT_CONFIGURED",
        message: "Message enregistré avec succès (notification email en attente de configuration SMTP).",
      });
    }

    let receiverEmail = (process.env.CONTACT_RECEIVER_EMAIL || process.env.SMTP_USER || 'contact@tonssproduction.com').trim();
    if (receiverEmail.includes('tonss-production.com')) {
      receiverEmail = receiverEmail.replace('tonss-production.com', 'tonssproduction.com');
    }
    const fromAddress = process.env.SMTP_FROM || `"TONSS Production" <${(process.env.SMTP_USER || 'contact@tonssproduction.com').trim()}>`;

    try {
      // 1. Notification à l'équipe TONSS Production
      await transporter.sendMail({
        from: fromAddress,
        to: receiverEmail,
        replyTo: email,
        subject: `[TONSS Site] Nouveau message de ${name} (${service || 'Demande générale'})`,
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #121212; color: #f1f5f9; padding: 24px; border-radius: 12px; border: 1px solid #27272a;">
            <div style="text-align: center; margin-bottom: 20px;">
              <h2 style="color: #FFD700; margin: 0; font-size: 22px; text-transform: uppercase; letter-spacing: 1px;">TONSS PRODUCTION</h2>
              <p style="color: #94a3b8; font-size: 13px; margin-top: 4px;">Nouvelle demande de contact reçue via tonssproduction.com</p>
            </div>
            
            <div style="background-color: #18181b; padding: 18px; border-radius: 8px; margin-bottom: 20px; border-left: 4px solid #FFD700;">
              <p style="margin: 6px 0;"><strong>Client / Expéditeur :</strong> ${safeName}</p>
              <p style="margin: 6px 0;"><strong>Email :</strong> <a href="mailto:${safeEmail}" style="color: #FFD700; text-decoration: none;">${safeEmail}</a></p>
              ${safePhone ? `<p style="margin: 6px 0;"><strong>Téléphone :</strong> <a href="tel:${safePhone}" style="color: #38bdf8; text-decoration: none;">${safePhone}</a></p>` : ''}
              ${safeService ? `<p style="margin: 6px 0;"><strong>Service souhaité :</strong> ${safeService}</p>` : ''}
              ${safeBudget ? `<p style="margin: 6px 0;"><strong>Budget estimé :</strong> ${safeBudget}</p>` : ''}
            </div>

            <div style="background-color: #18181b; padding: 18px; border-radius: 8px;">
              <h4 style="color: #FFD700; margin-top: 0; margin-bottom: 10px;">Message du client :</h4>
              <p style="white-space: pre-wrap; line-height: 1.6; color: #e2e8f0; margin: 0;">${safeMessage}</p>
            </div>

            <div style="text-align: center; margin-top: 24px; font-size: 11px; color: #64748b;">
              <p style="margin: 2px;">Studio Média Hybride • Dakar, Sénégal</p>
              <p style="margin: 2px;">PA1 02 des Parcelles Assainies • +221 33 843 77 35</p>
            </div>
          </div>
        `,
      });

      // 2. Email d'accusé de réception automatique au client
      try {
        await transporter.sendMail({
          from: fromAddress,
          to: email,
          subject: `Nous avons bien reçu votre demande - TONSS Production`,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #121212; color: #f1f5f9; padding: 24px; border-radius: 12px; border: 1px solid #27272a;">
              <div style="text-align: center; margin-bottom: 20px;">
                <h2 style="color: #FFD700; margin: 0; font-size: 22px; text-transform: uppercase;">TONSS PRODUCTION</h2>
                <p style="color: #94a3b8; font-size: 13px; margin-top: 4px;">Studio Média Hybride & Innovation Numérique</p>
              </div>
              
              <div style="background-color: #18181b; padding: 20px; border-radius: 8px; line-height: 1.6;">
                <p>Bonjour <strong>${safeName}</strong>,</p>
                <p>Nous vous remercions d'avoir contacté <strong>TONSS Production</strong>.</p>
                <p>Votre demande concernant <strong>« ${safeService || 'votre projet'} »</strong> a bien été transmise à notre équipe de production et à nos architectes technologiques.</p>
                <p>Nous étudions vos besoins et reviendrons vers vous sous un délai de <strong>24 heures ouvrées</strong>.</p>
              </div>

              <div style="text-align: center; margin-top: 24px; font-size: 12px; color: #94a3b8; line-height: 1.5;">
                <p style="color: #FFD700; font-weight: bold; margin: 4px 0;">TONSS Production</p>
                <p style="margin: 2px;">Dakar, Sénégal • PA1 02 des Parcelles Assainies</p>
                <p style="margin: 2px;">Téléphone : +221 33 843 77 35 / +221 78 012 88 62</p>
                <p style="margin: 2px;"><a href="https://tonssproduction.com" style="color: #38bdf8; text-decoration: none;">tonssproduction.com</a></p>
              </div>
            </div>
          `,
        });
      } catch (confirmErr) {
        console.warn("Notice: client auto-reply failed, but main notification succeeded:", confirmErr);
      }

      res.json({
        success: true,
        message: "Email envoyé avec succès.",
      });
    } catch (err: any) {
      console.error("Erreur lors de l'envoi de l'email SMTP:", err);
      res.status(500).json({
        success: false,
        error: "Erreur lors de l'envoi de l'email. Veuillez réessayer ou nous contacter par téléphone.",
      });
    }
  });

  // ==========================================
  // WHATSAPP CLOUD API - WEBHOOK
  // ==========================================

  // 1. Vérification du Webhook par Meta (GET)
  app.get('/api/webhook/whatsapp', (req, res) => {
    const verify_token = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
    if (!verify_token) {
      return res.sendStatus(503);
    }
    
    // Parse les paramètres de l'URL
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    // Vérifie si le mode et le token sont présents
    if (mode && token) {
      if (mode === 'subscribe' && token === verify_token) {
        console.log('WEBHOOK_VERIFIED');
        res.status(200).send(challenge);
      } else {
        res.sendStatus(403); // Forbidden
      }
    } else {
      res.sendStatus(400); // Bad Request
    }
  });

  // 2. Réception des messages WhatsApp (POST)
  app.post('/api/webhook/whatsapp', (req, res) => {
    const body = req.body;

    console.log("🔔 Nouveau webhook reçu de WhatsApp:", JSON.stringify(body, null, 2));

    if (body.object) {
      if (
        body.entry &&
        body.entry[0].changes &&
        body.entry[0].changes[0] &&
        body.entry[0].changes[0].value.messages &&
        body.entry[0].changes[0].value.messages[0]
      ) {
        const phoneNumberId = body.entry[0].changes[0].value.metadata.phone_number_id;
        const from = body.entry[0].changes[0].value.messages[0].from; // Numéro de l'expéditeur
        const msgBody = body.entry[0].changes[0].value.messages[0].text?.body; // Texte du message

        console.log(`💬 Message de ${from}: ${msgBody}`);
        
        // C'est ici que vous pourrez ajouter la logique pour sauvegarder le message dans Supabase
        // ou envoyer une réponse automatique via l'API WhatsApp.
      }
      res.sendStatus(200);
    } else {
      res.sendStatus(404);
    }
  });

  // ==========================================
  // SUPABASE SSR & ADMIN API ROUTES
  // ==========================================
  async function resolveCallerAdminRole(
    supabaseAdmin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
    caller: { id: string; app_metadata?: Record<string, any> }
  ): Promise<'super_admin' | 'admin' | null> {
    const jwtRole = caller.app_metadata?.role;
    if (jwtRole === 'super_admin' || jwtRole === 'admin') {
      return jwtRole;
    }

    const { data: profile } = await supabaseAdmin
      .from('users')
      .select('role')
      .eq('id', caller.id)
      .maybeSingle();

    if (profile?.role === 'super_admin' || profile?.role === 'admin') {
      return profile.role;
    }
    return null;
  }

  async function verifyAdminRequest(req: express.Request, res: express.Response) {
    const supabaseAdmin = createSupabaseAdminClient();
    const supabaseServer = createSupabaseServerClient(req, res);
    if (!supabaseAdmin || !supabaseServer) {
      res.status(503).json({
        success: false,
        error: "Service d'authentification indisponible.",
      });
      return null;
    }

    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    const { data: userResult, error: userError } = bearerToken
      ? await supabaseAdmin.auth.getUser(bearerToken)
      : await supabaseServer.auth.getUser();

    const caller = userResult?.user;
    if (userError || !caller) {
      res.status(401).json({ success: false, error: "Authentification requise." });
      return null;
    }

    const adminRole = await resolveCallerAdminRole(supabaseAdmin, caller);
    if (!adminRole) {
      res.status(403).json({ success: false, error: "Accès interdit." });
      return null;
    }

    return { supabaseAdmin, caller, adminRole };
  }

  // Vérification de session admin côté serveur (avant même de charger le chunk AdminDashboard)
  app.get('/api/admin/auth/session', async (req, res) => {
    const ctx = await verifyAdminRequest(req, res);
    if (!ctx) return;

    return res.json({
      authenticated: true,
      role: ctx.adminRole,
      userId: ctx.caller.id,
      email: ctx.caller.email,
    });
  });

  // Connexion Admin durcie : Honeypot + Rate Limiting (3 essais -> 15 min) + Audit + 2FA
  app.post('/api/admin/auth/login', async (req, res) => {
    const ip = getClientIp(req);
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 300);
    const supabaseAdmin = createSupabaseAdminClient();
    const supabaseServer = createSupabaseServerClient(req, res);

    if (!supabaseServer) {
      return res.status(503).json({
        success: false,
        error: "Service d'authentification indisponible.",
      });
    }

    // 1. Vérifier si l'IP est déjà bloquée (Rate limit ou Honeypot)
    const preCheck = checkAdminLoginBlock(ip);
    if (preCheck.blocked) {
      res.setHeader('Retry-After', String(preCheck.retryAfterSeconds || 900));
      return res.status(429).json({
        success: false,
        blocked: true,
        retryAfterSeconds: preCheck.retryAfterSeconds,
        error: preCheck.reason || "Trop de tentatives. Compte bloqué temporairement.",
      });
    }

    // 2. Validation stricte du payload JSON
    const parsed = validateAdminLoginPayload(req.body);
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: parsed.error });
    }

    const { email, password, website_url, totpCode } = parsed.data;

    // 3. Détection Honeypot (champ piège invisible website_url)
    if (website_url && website_url.length > 0) {
      await recordHoneypotTrigger(ip, email, userAgent, supabaseAdmin);
      return res.status(403).json({
        success: false,
        blocked: true,
        error: "Requête rejetée par le pare-feu applicatif.",
      });
    }

    const emailBlockCheck = checkAdminLoginBlock(ip, email);
    if (emailBlockCheck.blocked) {
      res.setHeader('Retry-After', String(emailBlockCheck.retryAfterSeconds || 900));
      return res.status(429).json({
        success: false,
        blocked: true,
        retryAfterSeconds: emailBlockCheck.retryAfterSeconds,
        error: emailBlockCheck.reason || "Trop de tentatives.",
      });
    }

    try {
      const { data, error } = await supabaseServer.auth.signInWithPassword({
        email,
        password,
      });

      if (error || !data.user || !data.session) {
        const failInfo = await recordAdminLoginFailure(ip, email, userAgent, supabaseAdmin);
        if (failInfo.blockedNow) {
          res.setHeader('Retry-After', String(failInfo.retryAfterSeconds || 900));
          return res.status(429).json({
            success: false,
            blocked: true,
            retryAfterSeconds: failInfo.retryAfterSeconds,
            error: "Trop de tentatives échouées. Formulaire bloqué pendant 15 minutes.",
          });
        }
        return res.status(401).json({
          success: false,
          remainingAttempts: failInfo.remainingAttempts,
          error: "Identifiants invalides.",
        });
      }

      // Vérifier le rôle super_admin / admin
      const adminRole = supabaseAdmin
        ? await resolveCallerAdminRole(supabaseAdmin, data.user)
        : (data.user.app_metadata?.role === 'super_admin' || data.user.app_metadata?.role === 'admin'
            ? data.user.app_metadata.role
            : null);

      if (!adminRole) {
        await supabaseServer.auth.signOut();
        const failInfo = await recordAdminLoginFailure(ip, email, userAgent, supabaseAdmin);
        return res.status(failInfo.blockedNow ? 429 : 403).json({
          success: false,
          blocked: failInfo.blockedNow,
          retryAfterSeconds: failInfo.retryAfterSeconds,
          error: "Accès refusé.",
        });
      }

      // Vérification 2FA (TOTP MFA) si un facteur vérifié est activé sur le compte
      const { data: factorsData } = await supabaseServer.auth.mfa.listFactors();
      const verifiedTotp = factorsData?.totp?.find((f) => f.status === 'verified');
      if (verifiedTotp) {
        if (!totpCode) {
          await supabaseServer.auth.signOut();
          return res.status(200).json({
            success: false,
            requiresMfa: true,
            message: "Authentification à deux facteurs (2FA) requise.",
          });
        }

        const { data: challengeData, error: challengeErr } =
          await supabaseServer.auth.mfa.challenge({ factorId: verifiedTotp.id });
        if (challengeErr || !challengeData) {
          await supabaseServer.auth.signOut();
          return res.status(401).json({
            success: false,
            error: "Impossible d'initier la vérification 2FA.",
          });
        }

        const { error: verifyErr } = await supabaseServer.auth.mfa.verify({
          factorId: verifiedTotp.id,
          challengeId: challengeData.id,
          code: totpCode,
        });
        if (verifyErr) {
          await supabaseServer.auth.signOut();
          const failInfo = await recordAdminLoginFailure(ip, email, userAgent, supabaseAdmin);
          return res.status(failInfo.blockedNow ? 429 : 401).json({
            success: false,
            blocked: failInfo.blockedNow,
            retryAfterSeconds: failInfo.retryAfterSeconds,
            error: "Code 2FA invalide.",
          });
        }
      }

      resetAdminLoginFailures(ip, email);
      await logSecurityAudit(supabaseAdmin, {
        ipAddress: ip,
        userEmail: email,
        userId: data.user.id,
        eventType: 'admin_login_success',
        details: `Connexion admin réussie (${adminRole}).`,
        userAgent,
      });

      return res.json({
        success: true,
        role: adminRole,
        session: data.session,
        user: {
          id: data.user.id,
          email: data.user.email,
        },
      });
    } catch (err) {
      console.error('Erreur auth admin:', err);
      return res.status(500).json({
        success: false,
        error: "Erreur lors de l'authentification.",
      });
    }
  });

  app.post('/api/admin/invite-client', async (req, res) => {
    const ctx = await verifyAdminRequest(req, res);
    if (!ctx) return;

    const parsed = validateInviteClientPayload(req.body);
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: parsed.error });
    }
    const { email } = parsed.data;

    try {
      const { data, error } = await ctx.supabaseAdmin.auth.admin.inviteUserByEmail(email, {
        data: { role: 'client' },
      });

      if (error) {
        if (error.message?.toLowerCase().includes('already') || error.status === 422) {
          return res.status(409).json({ success: false, error: "Cet email est déjà utilisé." });
        }
        return res.status(400).json({
          success: false,
          error: isProduction ? "Impossible d'inviter cet utilisateur." : error.message,
        });
      }

      if (data.user) {
        await ctx.supabaseAdmin.from('users').upsert(
          {
            id: data.user.id,
            email,
            role: 'client',
          },
          { onConflict: 'id' }
        );
      }

      return res.json({ success: true, user: data.user });
    } catch (err: any) {
      console.error("Erreur invitation Supabase:", err);
      return res.status(500).json({ success: false, error: "Erreur serveur lors de l'invitation." });
    }
  });

  app.delete('/api/admin/users/:id', async (req, res) => {
    const ctx = await verifyAdminRequest(req, res);
    if (!ctx) return;

    const parsedId = validateUuidParam(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ success: false, error: parsedId.error });
    }
    const userId = parsedId.data;

    try {
      await ctx.supabaseAdmin.from('users').delete().eq('id', userId);
      const { error } = await ctx.supabaseAdmin.auth.admin.deleteUser(userId);
      if (error) {
        console.warn("Supabase auth.admin.deleteUser warning:", error.message);
      }
      return res.json({ success: true });
    } catch (err: any) {
      console.error("Erreur suppression utilisateur Supabase:", err);
      return res.status(500).json({ success: false, error: "Erreur lors de la suppression." });
    }
  });

  // ==========================================
  // GOOGLE AI SEO & PAGES D'INDEXATION GOOGLE SEARCH (Admin uniquement)
  // ==========================================

  // 1. Liste des pages SEO générées par Google AI
  app.get('/api/seo/pages', async (req, res) => {
    const ctx = await verifyAdminRequest(req, res);
    if (!ctx) return;

    const pages = SEO_PAGES_DEFINITIONS.map(def => {
      const filePath = path.join(process.cwd(), 'public', 'seo-pages', `${def.slug}.html`);
      const exists = fs.existsSync(filePath);
      return {
        slug: def.slug,
        routePath: def.routePath,
        url: `https://tonssproduction.com${def.routePath}`,
        title: def.title,
        category: def.category,
        primaryKeyword: def.primaryKeyword,
        secondaryKeywords: def.secondaryKeywords,
        isGenerated: exists,
      };
    });

    res.json({
      total: pages.length,
      pages,
      sitemapUrl: 'https://tonssproduction.com/sitemap.xml',
      robotsUrl: 'https://tonssproduction.com/robots.txt'
    });
  });

  // 2. Déclencher la génération / actualisation des pages SEO avec Google AI (Gemini)
  app.post('/api/seo/generate-pages', async (req, res) => {
    const ctx = await verifyAdminRequest(req, res);
    if (!ctx) return;

    try {
      console.log("🤖 Lancement de la génération des pages d'indexation avec Google AI...");
      const result = await SeoAiService.generateAllPages();
      res.json({
        success: true,
        message: `${result.successCount} / ${result.total} pages SEO générées avec succès par Google AI pour l'indexation Google Search.`,
        data: result
      });
    } catch (err: any) {
      console.error("Erreur génération SEO:", err);
      res.status(500).json({
        success: false,
        error: isProduction ? "Erreur lors de la génération SEO." : (err.message || "Erreur lors de la génération avec Google AI")
      });
    }
  });

  // 3. Servir les pages SEO optimisées pour Google Search (Root paths)
  SEO_PAGES_DEFINITIONS.forEach(def => {
    app.get(def.routePath, async (req, res, next) => {
      try {
        const { html } = await SeoAiService.getOrGeneratePage(def);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400');
        res.send(html);
      } catch (err) {
        console.error(`Erreur rendu page SEO ${def.slug}:`, err);
        next();
      }
    });
  });

  // ==========================================
  // SEO STATIC FILES (robots.txt, sitemap.xml, favicon.ico)
  // ==========================================
  app.get('/favicon.ico', (req, res) => {
    res.type('image/x-icon');
    res.sendFile(path.join(process.cwd(), 'public', 'favicon.ico'));
  });

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain; charset=utf-8');
    res.sendFile(path.join(process.cwd(), 'public', 'robots.txt'));
  });

  app.get('/sitemap.xml', (req, res) => {
    res.type('application/xml; charset=utf-8');
    res.sendFile(path.join(process.cwd(), 'public', 'sitemap.xml'));
  });

  app.get('/feed.xml', (req, res) => {
    res.type('application/rss+xml; charset=utf-8');
    res.sendFile(path.join(process.cwd(), 'public', 'feed.xml'));
  });

  // ==========================================
  // CONFIGURATION FRONTEND (Vite / Express)
  // ==========================================
  
  if (process.env.NODE_ENV !== 'production') {
    // Mode Développement: Utiliser Vite comme middleware
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Mode Production: Servir les fichiers statiques de dist/
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Gestionnaire d'erreurs global (masquer les détails internes en production)
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled server error:', err);
    if (res.headersSent) return;
    res.status(500).json({
      success: false,
      error: isProduction ? 'Erreur interne du serveur.' : (err?.message || 'Erreur interne.'),
    });
  });

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
