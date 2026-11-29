# Prompt: Admin → Email flows (mapa i salut de tots els emails de SCP)

> Enganxa aquest prompt a Claude Code dins del repo. Es basa en l'auditoria del 29-11-2026 (dades reals de Supabase i Resend).

---

Crea a l'admin de SCP una pàgina nova **Admin → Email flows** (`admin/email-flows.html` + `admin/js/email-flows.js`) on es vegin TOTS els fluxos d'email del SaaS en un sol lloc, amb el seu estat (què funciona, què falla, què està aturat), i exposa el mateix informe perquè el pugui llegir el nostre agent **Grok Bot** (app d'escriptori de xAI, admet servidors MCP).

Segueix CLAUDE.md i AGENTS.md: canvis quirúrgics, estil de l'admin existent (`window.SCPA`, `A.boot`, `info()`, `panel`, `tag`), textos de l'admin en anglès (passen per `admin/js/i18n-admin*.js`), res de secrets al client, cap enviament real.

## 1. Inventari: què ha de sortir (llegeix el codi abans; no suposis)

| Flux | On viu | Disparador | Taula de seguiment |
|---|---|---|---|
| Transaccionals de facturació (13 plantilles: `trial_ending`, `payment_failed`, `cancellation_confirmed`…) | `supabase/functions/send-emails` | `stripe-webhook`, `billing-cron` | `email_delivery_logs`, `email_templates` |
| Recordatoris diaris (access ending, card expiring, trial tips) | `supabase/functions/billing-cron` | GitHub Actions `billing-daily.yml` | `email_delivery_logs` |
| Automatitzacions (6 fluxos: Welcome for new customers, Signed up not activated, Trial activation 7 days, Trial first saved idea, Second trial, Cancelled trial) | `supabase/functions/automation-send` | pg_cron `scp-automations` cada 5 min | `automation_flows`, `automation_enrollments`, `automation_sends`, `automation_log` |
| Benvinguda newsletter | `supabase/functions/newsletter-welcome` | Database Webhook INSERT `newsletter_signups` | `newsletter_signups.welcomed_at` |
| Newsletter setmanal | `pipeline/newsletter/weekly.mjs` + `supabase/functions/newsletter-draft` | GitHub Actions `newsletter.yml` → esborrany a Resend | `newsletter_issues` |
| Contacte / demo (equip + confirmació al visitant) | `supabase/functions/contact-notify` | Webhook INSERT `contact_requests` | (no en guarda; mira `email_events` per `provider_id`) |
| Avisos interns a l'equip | `admin-notify`, `admin-push` (correu de suport) | Webhooks | — |
| Retorn de Resend (delivered, bounced, complained, clicked, contact.updated) | `supabase/functions/resend-webhook` | Webhook de Resend | `email_events`, `email_suppressions` |

Si trobes algun altre `api.resend.com` al repo que no surti a la taula, afegeix-lo i digues-m'ho.

## 2. Diagnòstic que la pàgina ha de calcular (regles de semàfor)

Per a cada flux: **verd** (funciona), **groc** (atenció), **vermell** (trencat o aturat), amb la frase que ho explica i l'última data d'enviament.

Regles mínimes:
- Vermell si hi ha enviaments `queued` amb `scheduled_at` vençut fa > 1 h, o si `billing_settings.automations.sending_enabled = false` amb fluxos `active`.
- Vermell si una plantilla transaccional està desactivada i el flux que la "substitueix" no envia (cas `subscription_confirmed` → "Welcome for new customers").
- Groc si hi ha `skipped` amb "Not sent within 48 h" els últims 30 dies, `failed`, rebots o queixes de spam.
- Groc si un `newsletter_signups` té `welcomed_at` null després de 15 min.
- Groc si hi ha números de newsletter en esborrany i cap enviat en 14 dies.
- Verd si l'últim enviament és recent i sense errors.
- A dalt de tot: estat del domini a Resend (verificat, open/click tracking) i del webhook de Resend. Llegeix-ho des d'una Edge Function (mai la clau al navegador).

**El que ha de detectar avui** (auditoria 29-11-2026), perquè ho comprovis amb la pàgina acabada:
- ✅ Domini `sportscontentplaybook.com` verificat a Resend (eu-west-1), enviament actiu. Open tracking sí, click tracking **no**.
- ✅ Webhook de Resend actiu: 87 `delivered`, 11 `clicked`, 1 rebot (ja suprimit), 1 baixa.
- ✅ Transaccionals funcionant: `trial_ending` 12 enviats (l'últim avui), `payment_failed` 12, `cancellation_confirmed` 7, `payment_recovered` 2.
- ✅ 331 subscriptors de la newsletter amb benvinguda.
- 🔴 **Automatitzacions aturades**: `sending_enabled = false`, 6 fluxos `active` i **69 emails a la cua sense enviar** (alguns des del 28-10). Cap enviament real fins ara, només 1 test.
- 🔴 **Clients nous sense benvinguda**: `subscription_confirmed` està desactivat ("replaced by an automation flow", 18 saltats), però el flux que el substitueix no envia.
- 🟡 2 altes de newsletter sense benvinguda (footer 26-10, home-dock 24-11): revisa els logs de `newsletter-welcome`.
- 🟡 6 números de newsletter en esborrany i cap enviat.
- 🟡 Saltats per "Not sent within 48 h" (`plan_changed`, `subscription_reactivated`, `cancellation_confirmed`, `trial_ending`) al mes d'octubre.
- ℹ️ `trial_welcome` i `trial_tips` desactivats a propòsit.

## 3. Disseny de la pàgina

1. **Capçalera de salut**: Resend (domini, webhook), enviaments 7/30 dies, rebots, queixes, cua pendent.
2. **Llista de fluxos** (targetes o taula): nom, tipus (transactional / automation / newsletter / internal), disparador, semàfor + frase, últim enviament, enviats / saltats / fallits en 30 dies, enllaç a on s'edita (Memberships → Emails, Newsletter → Automations, Audience → Newsletter).
3. **Detall en clicar**: últims 20 enviaments (destinatari emmascarat `m***@club.com`, estat, error) i passos del flux d'automatització.
4. **Res d'accions perilloses aquí**: sense botó per activar `sending_enabled` ni per enviar newsletters. Només enllaços a les pàgines on ja es fa, amb la confirmació que ja tenen.

Responsiu (mòbil 375 px sense scroll horitzontal). Afegeix l'entrada al menú de l'admin al costat de Newsletter/Automations.

## 4. Dades: una sola RPC + una Edge Function

- RPC `public.admin_email_health()` (`security definer`, només `is_admin()`, `revoke` per a `anon`), que retorna JSON amb tots els fluxos i els seus números. Guarda l'SQL a `supabase/email-health.sql`.
- Edge Function `email-health`, només GET:
  - superadmin (JWT) → el JSON de la RPC + l'estat de Resend (`GET /domains`, `GET /webhooks` amb `RESEND_API_KEY`, que ja existeix);
  - Grok Bot → mateix JSON amb la capçalera `x-agent-key` = secret nou `EMAIL_AGENT_KEY`. Sense correus en clar: emmascarats.

## 5. Connexió amb Grok Bot (només lectura)

Grok Bot és l'app d'escriptori de xAI (`/Applications/Grok Bot.app`) i admet servidors MCP.
- Crea un servidor MCP local petit a `pipeline/mcp/email-health.mjs` (stdio, SDK oficial `@modelcontextprotocol/sdk`) amb dues eines:
  - `email_flows_status` → crida `email-health` i retorna el resum (semàfor per flux);
  - `email_flow_detail(flow)` → els últims enviaments d'un flux.
- L'MCP llegeix `EMAIL_AGENT_KEY` de l'entorn, mai del codi. Documenta a `docs/grok-bot-email-health.md` com afegir-lo a Grok Bot.
- Cap eina d'escriptura: ni enviar, ni activar fluxos, ni tocar plantilles. Si en el futur en volem, a part i amb aprovació.

## 6. Verificació abans de donar-ho per acabat

1. La pàgina carrega a `localhost:5173/admin/email-flows.html` i mostra exactament els 🔴/🟡/✅ de l'apartat 2 (contrasta'ls amb SQL directe).
2. Un usuari no admin rep 401/403 a la RPC i a la funció; sense `x-agent-key` vàlida, 401.
3. Mòbil 375 px correcte, i la resta de seccions de l'admin intactes.
4. `node pipeline/mcp/email-health.mjs` respon a `email_flows_status` amb el mateix semàfor.
5. Cap email enviat, cap setting canviat (`sending_enabled` continua `false`).
6. Commit i push, i resum en català del que s'ha vist.

## Fora d'abast

No activis les automatitzacions, no enviïs la newsletter, no canviïs plantilles ni el tracking de Resend. Aquestes decisions són d'en Martí: deixa-les llistades com a "Decisions pendents" a la pàgina.
