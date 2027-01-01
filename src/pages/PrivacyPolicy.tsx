import { useSeoMeta } from '@unhead/react';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { MessageShopLink } from '@/components/messages/MessageShopLink';

const PrivacyPolicy = () => {
  useSeoMeta({
    title: 'Privacy Policy | Robotechy',
    description:
      'How Robotechy handles delivery details, Nostr messages and Lightning payments, and how to make a privacy request.',
  });

  return (
    <div className="min-h-screen bg-white dark:bg-neutral-950">
      <Header />
      <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        <h1 className="text-3xl font-bold tracking-tight">Privacy Policy</h1>
        <p className="mt-2 text-sm text-muted-foreground">Policy version of 31 December 2026</p>
        <div className="mt-7 space-y-8 break-words leading-7 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_p+p]:mt-3">
          <p>
            Robotechy runs robotechy.com and is responsible for the information we use to answer
            questions, take payment and deliver orders. You can browse without signing in.
          </p>

          <section>
            <h2>What happens when you order</h2>
            <p>
              Your browser sends RobotechyShop an encrypted Nostr order (NIP-17) with your public
              key, order number, items, total, delivery details and any contact details or notes you
              provide. It also tries to send a second encrypted message with a readable summary,
              including your name and prices. This summary repeats the delivery address, email,
              phone number and order note you provide.
            </p>
            <p>
              We use your delivery details to check postage, dispatch your order and contact you
              about it. We share the details needed for delivery with the carrier. Only include
              information needed for your order.
            </p>
          </section>

          <section>
            <h2>What the payment service keeps</h2>
            <p>
              Our automated service can decrypt messages sent to the shop. It checks the order
              against our catalogue and uses the destination country to check postage. It may read
              the country from the end of your address. If the checks fail, it may decline the
              order. You can <MessageShopLink>ask us to review it</MessageShopLink>.
            </p>
            <p>
              We use Bitcoin Lightning for payments. Our payment provider creates an invoice using
              the amount. Our order processor omits the order number from invoice requests. We check
              your payment against the invoice.
            </p>
            <p>
              The payment file stores order and receipt references, proof of payment, your Nostr
              public key, invoice, amount, payment hash, timestamps, message identifiers, delivery
              status and any verification link. We exclude the name, delivery address, email, phone
              and message fields from this file. They remain in the shop’s encrypted messages.
            </p>
            <p>
              The service uses a two-day window to prevent duplicate processing and a 30-day window
              for invoices so it can check later payments. If an invoice or a status message still
              needs delivery, the service can retain the related payment record and your public key
              for longer. It clears expired entries when it next saves the payment file
              successfully. These windows do not apply to messages, logs or backups.
            </p>
            <p>
              Earlier versions of our order service could include contact or delivery details in
              diagnostic logs. We have not verified removal of all historical logs and backup
              copies. You can <MessageShopLink>contact us about a past order</MessageShopLink>{' '}
              without repeating your address.
            </p>
          </section>

          <section>
            <h2>Messages, custom prints and public posts</h2>
            <p>
              We use the public profile associated with your Nostr key and the messages, design
              details or links you send to answer questions and prepare quotes. A link may give the
              shop access to files on another service. Check its sharing settings before sending it.
            </p>
            <p>
              Nostr relays are independent servers that carry messages. Encryption protects the
              contents in transit, but the recipients can read them. Relays can see connection
              details and some routing information, including recipient keys. For NIP-04 messages,
              the content is encrypted but both public keys and the time of sending are visible.
            </p>
            <p>
              Custom print requests use encrypted Nostr messages (NIP-17). We receive the design
              details, print settings, estimate, postage choices and notes you submit. Guests must
              provide a reply email. Signed-in customers may add one. If you attach a model, your
              browser rebuilds and encrypts it before uploading it to Blossom. The shop receives the
              download link and decryption key inside an encrypted message.
            </p>
            <p>
              Public comments and profile information may be copied by anyone. Keep contact
              information and private designs out of public posts. We cannot guarantee deletion of
              copies held by independent relays, other people or their devices.
            </p>
          </section>

          <section>
            <h2>Custom print projects</h2>
            <p>
              Unsaved work stays in this tab. Each time you save a project, you share its name,
              settings, notes and design with RobotechyShop. Isaac can download the model and send
              you a revision. Saving is separate from requesting a quote. The reply email field is
              excluded from saved projects.
            </p>
            <p>
              Your browser encrypts models before uploading them to Blossom. Nostr relays store
              encrypted project records and may see recipient keys and timing. Sign in with the same
              Nostr account to open available versions on another device. Earlier versions may
              remain on relays. We cannot guarantee availability, so keep your own backup.
            </p>
          </section>

          <section>
            <h2>Shop messages</h2>
            <p>
              The customer inbox shows conversations with RobotechyShop. Your signer may need to
              open the outer envelope of other messages to identify the sender. Anyone who controls
              the shop key, including the order service, can decrypt shop messages and shared
              projects.
            </p>
            <p>
              When you send a picture, your browser resizes it, converts it to JPEG and encrypts it
              before uploading it to Blossom. The sender and recipient receive encrypted access
              details. Keep sensitive information out of pictures.
            </p>
          </section>

          <section>
            <h2>Your browser and other services</h2>
            <p>
              This site uses browser storage for your basket, preferences, sign-in and message
              history. The message cache can store public keys, timestamps, order references,
              amounts, destination country, shipping option, Lightning invoice and proof of payment
              in plain text.
            </p>
            <p>
              Depending on how you sign in, the browser may also store your private key. A browser
              extension or remote signer lets you sign in without entering your private key on the
              site. Never send us your private key.
            </p>
            <p>
              On a shared device, sign out and clear site data after use. Make sure you can access
              your account elsewhere first. Clearing site data removes local copies and settings. It
              does not recall messages you have sent.
            </p>
            <p>
              The host, relays, image hosts and exchange-rate services such as CoinGecko, Kraken and
              Coinbase may receive your IP address and technical request details when your browser
              connects to them. Your wallet and payment provider also process payment information.
              These services may operate outside the UK and have their own retention policies.
            </p>
          </section>

          <section>
            <h2>Why we use your information</h2>
            <p>
              We process quotes and orders to take steps you request before a purchase and to fulfil
              our contract with you. Our legitimate interests include running the shop securely,
              answering enquiries and preventing duplicate payments. We also keep records or share
              information when required by law.
            </p>
            <p>
              We keep correspondence and order records we control for as long as needed to respond,
              deliver orders, deal with returns or disputes and meet legal obligations. We do not
              intentionally collect personal information from children. A parent or guardian can
              contact us about a child’s information.
            </p>
          </section>

          <section>
            <h2>Your rights and how to contact us</h2>
            <p>
              Depending on the circumstances, you can ask to see, correct, erase or receive a
              portable copy of your information. You can also ask us to restrict its use or object
              to processing based on legitimate interests.
            </p>
            <p>
              <MessageShopLink>Message RobotechyShop</MessageShopLink> on Nostr to ask a question,
              exercise your rights or make a complaint. Sign in when prompted. Include an order
              reference if relevant. You can also complain to the{' '}
              <a
                href="https://ico.org.uk/make-a-complaint/"
                className="underline underline-offset-4"
              >
                UK Information Commissioner’s Office
              </a>{' '}
              or your local data protection authority.
            </p>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  );
};

export default PrivacyPolicy;
