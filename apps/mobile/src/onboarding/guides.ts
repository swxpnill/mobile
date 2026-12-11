import type { SetupStepKey } from '@tonnage/shared';
import type { TargetId } from './tours';

/** One coach card of a setup guide (canvas 53). */
export interface GuideCard {
  id: string;
  /** No target: the card shows centred and the whole screen but the card is blocked. */
  target?: TargetId;
  tag: string;
  title: string;
  body: string;
  /** No Next: the guide moves on when this target appears (the wizard's next page). */
  advanceWhen?: TargetId;
}

/** A setup step's guide over its form (TON-62 PR 3b). The last card's target is the save button. */
export interface Guide {
  step: SetupStepKey;
  /** "Setup guide · n of 7 · {barTitle}". */
  barTitle: string;
  cards: GuideCard[];
  /** The last card's button; it runs the form's own submit. */
  saveLabel: string;
  /** Form field name → its card's target, so a field the server refused reopens its card. */
  fieldTargets: Record<string, TargetId>;
}

/** Done toasts and "Next: …" use these. */
export const STEP_LABEL: Record<SetupStepKey, string> = {
  company: 'Company',
  plant: 'Plant',
  products: 'Products',
  customers: 'Customers',
  partners: 'Brokers',
  team: 'Team',
  firstOrder: 'First order',
};

const save = (title: string, body: string, tag = 'Save'): GuideCard => ({ id: 'save', target: 'guide.save', tag, title, body });

export const GUIDES: Record<SetupStepKey, Guide> = {
  company: {
    step: 'company',
    barTitle: 'Add company',
    saveLabel: 'Save & continue',
    cards: [
      { id: 'code', target: 'company.code', tag: 'Short code', title: 'A short code', body: 'Shown on every order, truck and report, like AIP. 2 to 5 capital letters, unique in your business.' },
      { id: 'name', target: 'company.name', tag: 'Name', title: 'Company name', body: 'The legal name, as on the GST certificate.' },
      { id: 'gstin', target: 'company.gstin', tag: 'GSTIN', title: 'GSTIN', body: 'Type the 15-character GSTIN. We check the format, the state and the check digit as you type. Leave it empty if the company has none.' },
      { id: 'colour', target: 'company.colour', tag: 'Colour', title: 'Pick a colour (optional)', body: 'Each company can have its own colour, so you can tell units apart on Home and Dispatch. Automatic is fine too.' },
      { id: 'prefix', target: 'company.prefix', tag: 'Prefix', title: 'Order number prefix', body: 'Filled in from the code, like SO-AIP. Change it if this company uses another.' },
      save('Save, then add a plant', 'Your first company is ready. Next the guide helps you add its plant, where trucks are weighed.'),
    ],
    fieldTargets: { code: 'company.code', name: 'company.name', gstin: 'company.gstin', colorSlot: 'company.colour', orderPrefix: 'company.prefix' },
  },
  plant: {
    step: 'plant',
    barTitle: 'Add plant',
    saveLabel: 'Save & continue',
    cards: [
      { id: 'name', target: 'plant.name', tag: 'Plant', title: 'Plant name', body: 'The plant where trucks are loaded and weighed, like Siltara.' },
      { id: 'city', target: 'plant.city', tag: 'City', title: 'Town or city', body: 'Shown beside the plant name on trucks and tasks.' },
      save('Save, then add products', 'Next: the products you sell.'),
    ],
    fieldTargets: { name: 'plant.name', location: 'plant.city' },
  },
  products: {
    step: 'products',
    barTitle: 'Add a product',
    saveLabel: 'Save & continue',
    cards: [
      { id: 'category', target: 'product.category', tag: 'Category', title: 'Pick a category', body: 'Like TMT or Ingot. Tap + New to add your own.' },
      { id: 'size', target: 'product.size', tag: 'Grade and size', title: 'Grade and size', body: 'Together they name the product on orders, like Fe 500D 12 mm.' },
      { id: 'conversion', target: 'product.conversion', tag: 'Conversion', title: 'Conversion', body: 'Added to the basic rate on orders for this product. Leave it empty if there is none.' },
      { id: 'lengths', target: 'product.lengths', tag: 'Lengths', title: 'Standard lengths', body: 'The lengths you sell it in. Type one and tap Add length.' },
      { id: 'companies', target: 'product.companies', tag: 'Made by', title: 'Which companies make it', body: 'Tick each company that makes this product.' },
      save('Save, then add a customer', 'Next: your first customer.'),
    ],
    fieldTargets: { category: 'product.category', grade: 'product.size', sizeLabel: 'product.size', conversionPerMt: 'product.conversion', length: 'product.lengths', standardLengths: 'product.lengths', companyIds: 'product.companies' },
  },
  customers: {
    step: 'customers',
    barTitle: 'Add a customer',
    saveLabel: 'Save & continue',
    cards: [
      { id: 'name', target: 'party.name', tag: 'Customer', title: 'Business name', body: 'The name you bill, as on their GST certificate.' },
      { id: 'gstin', target: 'party.gstin', tag: 'GSTIN', title: 'GSTIN', body: 'Optional. We check the format and the check digit as you type.' },
      { id: 'city', target: 'party.city', tag: 'City', title: 'City', body: 'Helps you tell parties with similar names apart.' },
      { id: 'contact', target: 'party.contact', tag: 'Contacts', title: 'Who to call', body: 'Add a contact and their number. Tick WhatsApp to send vehicle requests there.' },
      { id: 'billTo', target: 'party.billTo', tag: 'Bill to', title: 'Bill-to address', body: 'Printed on loading slips.' },
      { id: 'shipTo', target: 'party.shipTo', tag: 'Ship to', title: 'Ship-to sites', body: 'Add each delivery site. Orders pick one of these.' },
      save('Save, then add a broker', 'Next: a broker or transporter.'),
    ],
    fieldTargets: { name: 'party.name', gstin: 'party.gstin', city: 'party.city', contacts: 'party.contact', billTo: 'party.billTo', shipTo: 'party.shipTo', addresses: 'party.shipTo' },
  },
  partners: {
    step: 'partners',
    barTitle: 'Add a broker',
    saveLabel: 'Save & continue',
    cards: [
      { id: 'name', target: 'party.name', tag: 'Broker', title: 'Business name', body: "The broker's firm or their own name." },
      { id: 'commission', target: 'party.commission', tag: 'Commission', title: 'Default commission per MT', body: 'Earned on every dispatch through them, fixed at dispatch in their ledger.' },
      { id: 'contact', target: 'party.contact', tag: 'Contacts', title: 'Who to call', body: 'Their number, with WhatsApp ticked if they use it.' },
      save('Save, then invite your team', 'Next: invite the people who work with you.'),
    ],
    fieldTargets: { name: 'party.name', defaultCommissionPerMt: 'party.commission', contacts: 'party.contact' },
  },
  team: {
    step: 'team',
    barTitle: 'Invite your team',
    saveLabel: 'Send invite & continue',
    cards: [
      { id: 'name', target: 'invite.name', tag: 'Name', title: 'Their name', body: 'As they will see it in Tonnage.' },
      { id: 'email', target: 'invite.email', tag: 'Email', title: 'Their email', body: 'They create their Tonnage account with this email and see your invite. Nothing is sent: tell them to open Tonnage.' },
      { id: 'mobile', target: 'invite.mobile', tag: 'Mobile', title: 'Mobile number', body: 'For calls and WhatsApp from Tonnage. They sign in with their email, not this number.' },
      { id: 'role', target: 'invite.role', tag: 'Role', title: 'What they do', body: 'Each role sees only what it needs. The preview shows what they can do.' },
      { id: 'plants', target: 'invite.plants', tag: 'Plants', title: 'Which plants', body: 'Supervisors have one plant; plant heads one or more.' },
      save('Send the invite', 'Next: book your first order.', 'Invite'),
    ],
    fieldTargets: { name: 'invite.name', email: 'invite.email', mobile: 'invite.mobile', role: 'invite.role', plantIds: 'invite.plants' },
  },
  firstOrder: {
    step: 'firstOrder',
    barTitle: 'Book your first order',
    saveLabel: 'Create order',
    cards: [
      { id: 'customer', target: 'wizard.customer', tag: 'Customer', title: 'Who is buying', body: 'Pick the customer you added.' },
      { id: 'broker', target: 'wizard.broker', tag: 'Broker', title: 'Through a broker?', body: 'Pick the broker and check the commission. No broker on this deal? Set Order type to Customer.' },
      { id: 'next1', target: 'wizard.continue', advanceWhen: 'wizard.addLine', tag: 'Continue', title: 'Then tap Continue', body: 'Next you add what they are buying.' },
      { id: 'addLine', target: 'wizard.addLine', advanceWhen: 'wizard.line', tag: 'Items', title: 'Add a line', body: 'Tap here, then pick the company, the product, the quantity and the rate.' },
      { id: 'line', target: 'wizard.line', tag: 'Line', title: 'Check the line', body: 'Tap a line to change it. Add more lines the same way.' },
      { id: 'next2', target: 'wizard.continue', advanceWhen: 'wizard.review', tag: 'Continue', title: 'Then tap Continue', body: 'Last, check the order.' },
      { id: 'review', target: 'wizard.review', tag: 'Review', title: 'Check everything', body: 'Quantities, rates and the total, before you create it.' },
      save('Create the order', 'Your first order. Trucks can be assigned from it.', 'Create'),
    ],
    fieldTargets: {},
  },
};
