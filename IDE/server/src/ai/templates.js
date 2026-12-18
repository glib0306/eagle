'use strict';
// Industry template library: ready descriptions for the application generator (ai/generator.js). Choosing one in
// Generate App fills the description, title and table prefix; it can be changed before generating. Every template is
// checked by the generator and the data model and application validators in the tests.
const TEMPLATES = [
  { id: 'mes-production', industry: 'Manufacturing', title: 'Production Orders', prefix: 'prd',
    summary: 'Work orders through their states, the operations of each order, machines and the output reported per shift.',
    spec: [
      'Product: code, name, unit, standard time integer',
      'Machine: code, name, location, status (running, idle, down, maintenance)',
      'Work order: number, product -> Product, quantity integer, due date, status (planned, released, running, done, cancelled), notes long text',
      'Operation: work order -> Work order, step integer, machine -> Machine, planned minutes integer, status (waiting, running, done)',
      'Output report: work order -> Work order, machine -> Machine, shift date, good quantity integer, scrap quantity integer, reported_at'
    ].join('\n') },
  { id: 'quality', industry: 'Manufacturing', title: 'Quality Management', prefix: 'qms',
    summary: 'Inspections with their results, non-conformities from finding to closure, and corrective actions.',
    spec: [
      'Inspection: number, item, lot, inspection date, result (pass, fail, conditional), inspector, notes long text',
      'Nonconformity: number, inspection -> Inspection, found date, severity (minor, major, critical), status (open, contained, analysed, closed), description long text',
      'Corrective action: nonconformity -> Nonconformity, action long text, owner, due date, status (planned, doing, verified), signature'
    ].join('\n') },
  { id: 'maintenance', industry: 'Manufacturing', title: 'Maintenance (CMMS)', prefix: 'cmms',
    summary: 'Assets, preventive plans and maintenance requests with their work and spare parts.',
    spec: [
      'Asset: code, name, location, category, installed date, status (in service, out of service, retired)',
      'Maintenance plan: asset -> Asset, task, every days integer, next date',
      'Request: number, asset -> Asset, reported_at, priority (low, normal, high, urgent), status (new, assigned, working, done), problem long text, photo',
      'Work log: request -> Request, technician, work date, hours number, parts used long text, signature'
    ].join('\n') },
  { id: 'smart-farm', industry: 'Agriculture', title: 'Smart Greenhouse', prefix: 'farm',
    summary: 'Greenhouses and their crops, sensor readings, and field tasks for the growers.',
    spec: [
      'Greenhouse: code, name, location, area number',
      'Crop: greenhouse -> Greenhouse, variety, planted date, expected harvest date, stage (seedling, growing, flowering, harvest)',
      'Reading: greenhouse -> Greenhouse, measured_at, temperature, humidity number, soil moisture number',
      'Field task: greenhouse -> Greenhouse, task, due date, status (todo, doing, done), worker'
    ].join('\n') },
  { id: 'warehouse', industry: 'Logistics', title: 'Warehouse', prefix: 'wms',
    summary: 'Items and their locations, goods received and goods shipped.',
    spec: [
      'Item: sku, name, unit, minimum stock integer',
      'Location: code, zone, capacity integer',
      'Receipt: number, item -> Item, location -> Location, quantity integer, received date, supplier',
      'Shipment: number, item -> Item, quantity integer, ship date, customer, status (picking, packed, shipped, delivered)'
    ].join('\n') },
  { id: 'fleet', industry: 'Logistics', title: 'Fleet and Deliveries', prefix: 'fleet',
    summary: 'Vehicles, drivers, delivery trips with their status and proof of delivery.',
    spec: [
      'Vehicle: plate number, model, capacity number, status (available, on trip, service)',
      'Driver: name, phone, licence number',
      'Trip: number, vehicle -> Vehicle, driver -> Driver, trip date, destination, place, status (planned, on the way, delivered, failed), signature'
    ].join('\n') },
  { id: 'purchasing', industry: 'Trade', title: 'Purchasing', prefix: 'buy',
    summary: 'Suppliers, purchase requests that need approval and the orders that follow.',
    spec: [
      'Supplier: name, phone, email, city',
      'Purchase request: number, title, supplier -> Supplier, request date, amount money, status (submitted, approved, rejected), reason long text',
      'Purchase order: number, request -> Purchase request, order date, amount money, status (sent, received, paid)'
    ].join('\n') },
  { id: 'hr-leave', industry: 'Services', title: 'Leave Requests', prefix: 'hr',
    summary: 'Employees, their leave requests through approval, and the leave balance per year.',
    spec: [
      'Employee: employee number, name, department, email, phone',
      'Leave request: employee -> Employee, kind (annual, sick, unpaid, other), start date, end date, days number, status (submitted, approved, rejected), reason long text',
      'Leave balance: employee -> Employee, year integer, entitled days number, taken days number'
    ].join('\n') },
  { id: 'service-desk', industry: 'Services', title: 'Service Desk', prefix: 'desk',
    summary: 'Customers, their tickets from new to closed, and the visits made for them.',
    spec: [
      'Customer: name, phone, email, address',
      'Ticket: number, customer -> Customer, opened_at, priority (low, normal, high), status (new, assigned, waiting, solved, closed), subject, description long text',
      'Visit: ticket -> Ticket, visit date, technician, place, work long text, signature'
    ].join('\n') },
  { id: 'livestock', industry: 'Agriculture', title: 'Livestock Herd', prefix: 'herd',
    summary: 'Animals with their tags, weighings, health treatments and breeding records.',
    spec: [
      'Animal: tag number, name, species (cattle, sheep, goat, pig), breed, sex (male, female), birth date, status (active, sold, dead)',
      'Weighing: animal -> Animal, weighed date, weight number, scale',
      'Health event: animal -> Animal, event date, kind (vaccination, treatment, checkup), medicine, dose, withdrawal end date, vet, notes long text',
      'Breeding: female -> Animal, service date, method (natural, insemination), expected birth date, status (served, pregnant, calved, failed)'
    ].join('\n') },
  { id: 'poultry', industry: 'Agriculture', title: 'Poultry Flocks', prefix: 'pltr',
    summary: 'Flocks in their houses, daily feed, water and mortality, and egg collection.',
    spec: [
      'House: code, name, capacity integer',
      'Flock: code, house -> House, breed, placed date, birds placed integer, status (growing, laying, depleted)',
      'Daily record: flock -> Flock, record date, feed kg number, water litres number, mortality integer, temperature',
      'Egg collection: flock -> Flock, collected date, eggs integer, broken integer, grade (A, B, C)'
    ].join('\n') },
  { id: 'aquaculture', industry: 'Agriculture', title: 'Aquaculture Ponds', prefix: 'aqua',
    summary: 'Ponds, fish stocking, water quality readings and harvests.',
    spec: [
      'Pond: code, name, area number, depth number, status (empty, stocked, harvesting, fallow)',
      'Stocking: pond -> Pond, species, stocked date, fingerlings integer, average weight number',
      'Water reading: pond -> Pond, measured_at, temperature, dissolved oxygen number, ph number, ammonia number',
      'Harvest: pond -> Pond, harvest date, weight kg number, buyer, amount money'
    ].join('\n') },
  { id: 'crop-irrigation', industry: 'Agriculture', title: 'Crops and Irrigation', prefix: 'crop',
    summary: 'Fields, plantings through their stages, irrigation runs and pest observations.',
    spec: [
      'Field: code, name, area number, soil type, location',
      'Planting: field -> Field, crop, variety, sown date, stage (sown, growing, flowering, harvested), expected yield number',
      'Irrigation: field -> Field, started_at, minutes integer, water m3 number, method (drip, sprinkler, flood)',
      'Pest observation: field -> Field, observed date, pest, severity (low, medium, high), action long text, photo'
    ].join('\n') },
  { id: 'clinic', industry: 'Healthcare', title: 'Clinic Administration', prefix: 'clin',
    summary: 'Patients, appointments from booking to completion, and admissions to wards.',
    spec: [
      'Patient: patient number, name, birth date, sex (male, female), phone, address',
      'Doctor: name, speciality, phone',
      'Appointment: patient -> Patient, doctor -> Doctor, appointment_at, reason, status (booked, arrived, done, cancelled, no show)',
      'Admission: patient -> Patient, ward, bed, admitted date, discharged date, status (admitted, discharged)'
    ].join('\n') },
  { id: 'laboratory', industry: 'Healthcare', title: 'Laboratory', prefix: 'lab',
    summary: 'Samples received, tests ordered on them and their verified results.',
    spec: [
      'Test type: code, name, unit, normal range',
      'Sample: number, patient, collected_at, kind (blood, urine, tissue, other), status (received, testing, reported, rejected)',
      'Test order: sample -> Sample, test type -> Test type, ordered by, status (ordered, running, done)',
      'Result: test order -> Test order, value, flag (normal, low, high, critical), verified by, verified_at'
    ].join('\n') },
  { id: 'medical-equipment', industry: 'Healthcare', title: 'Medical Equipment and Pharmacy', prefix: 'medeq',
    summary: 'Medical devices with their calibrations, and the pharmacy stock with expiry dates.',
    spec: [
      'Device: asset number, name, model, department, status (in use, calibration due, repair, retired)',
      'Calibration: device -> Device, calibrated date, next date, result (pass, fail), technician, signature',
      'Medicine: code, name, form, unit, minimum stock integer',
      'Stock batch: medicine -> Medicine, batch number, expiry date, quantity integer, status (available, quarantined, expired)'
    ].join('\n') },
  { id: 'student-information', industry: 'Education', title: 'Student Information', prefix: 'sis',
    summary: 'Students, courses, enrolments and examination results.',
    spec: [
      'Student: student number, name, birth date, class, guardian phone, status (enrolled, graduated, left)',
      'Course: code, name, teacher, credits integer',
      'Enrolment: student -> Student, course -> Course, term, status (enrolled, completed, dropped)',
      'Exam result: enrolment -> Enrolment, exam date, score number, grade (A, B, C, D, F)'
    ].join('\n') },
  { id: 'training', industry: 'Education', title: 'Training Management', prefix: 'trn',
    summary: 'Training courses, sessions, attendees and their certificates.',
    spec: [
      'Training course: code, title, hours integer, valid months integer',
      'Session: course -> Training course, session date, trainer, place, status (planned, held, cancelled)',
      'Attendance: session -> Session, person, attended (yes, no), score number, certificate expiry date, signature'
    ].join('\n') },
  { id: 'crm', industry: 'Business', title: 'Customers and Sales (CRM)', prefix: 'crm',
    summary: 'Accounts, contacts, opportunities through the sales stages, and activities.',
    spec: [
      'Account: name, industry, city, phone, website',
      'Contact: account -> Account, name, title, email, phone',
      'Opportunity: account -> Account, name, amount money, close date, stage (lead, qualified, proposal, won, lost), owner',
      'Activity: opportunity -> Opportunity, activity date, kind (call, meeting, email, visit), notes long text'
    ].join('\n') },
  { id: 'accounting', industry: 'Business', title: 'Invoices and Payments', prefix: 'acc',
    summary: 'Customers, invoices from draft to paid, their lines and the payments received.',
    spec: [
      'Customer: name, tax number, address, email',
      'Invoice: number, customer -> Customer, invoice date, due date, total money, status (draft, sent, paid, overdue, void)',
      'Invoice line: invoice -> Invoice, description, quantity number, unit price money, tax rate number',
      'Payment: invoice -> Invoice, paid date, amount money, method (cash, bank, card)'
    ].join('\n') },
  { id: 'projects', industry: 'Business', title: 'Project Management', prefix: 'pm',
    summary: 'Projects, their tasks on a board, and the hours logged.',
    spec: [
      'Project: code, name, client, start date, end date, budget money, status (planned, active, on hold, closed)',
      'Task: project -> Project, title, assignee, due date, priority (low, normal, high), status (todo, doing, review, done)',
      'Timesheet: task -> Task, person, work date, hours number, notes long text'
    ].join('\n') },
  { id: 'construction', industry: 'Construction', title: 'Construction Sites', prefix: 'site',
    summary: 'Sites, work packages, daily reports and safety inspections.',
    spec: [
      'Site: code, name, address, place, start date, status (preparing, building, finishing, handed over)',
      'Work package: site -> Site, name, contractor, planned end date, percent complete integer, status (waiting, working, done)',
      'Daily report: site -> Site, report date, workers integer, weather, work done long text, photo',
      'Safety inspection: site -> Site, inspected date, inspector, result (safe, findings, stop work), findings long text, signature'
    ].join('\n') },
  { id: 'energy-meters', industry: 'Energy', title: 'Energy and Utility Meters', prefix: 'nrg',
    summary: 'Meters and their readings, consumption per period, and outages.',
    spec: [
      'Meter: number, kind (electricity, water, gas, steam), location, unit, status (active, faulty, removed)',
      'Meter reading: meter -> Meter, read_at, value number, source (manual, device)',
      'Outage: location, started_at, ended_at, cause, status (open, restored, analysed), notes long text'
    ].join('\n') },
  { id: 'hotel', industry: 'Hospitality', title: 'Hotel Rooms and Bookings', prefix: 'htl',
    summary: 'Rooms, guests and bookings from reservation to checkout.',
    spec: [
      'Room: number, kind (single, double, suite), floor integer, rate money, status (clean, occupied, dirty, out of order)',
      'Guest: name, phone, email, document number',
      'Booking: guest -> Guest, room -> Room, arrival date, departure date, amount money, status (reserved, checked in, checked out, cancelled)'
    ].join('\n') },
  { id: 'property', industry: 'Real estate', title: 'Property and Leases', prefix: 'prop',
    summary: 'Properties, units, leases and the rent paid.',
    spec: [
      'Property: code, name, address, place',
      'Unit: property -> Property, number, area number, status (vacant, let, maintenance)',
      'Lease: unit -> Unit, tenant, start date, end date, monthly rent money, status (draft, active, ended)',
      'Rent payment: lease -> Lease, period, paid date, amount money'
    ].join('\n') },
  { id: 'environment', industry: 'Environmental', title: 'Environmental Monitoring', prefix: 'env',
    summary: 'Monitoring points, samples with their measurements, and incidents.',
    spec: [
      'Monitoring point: code, name, place, medium (air, water, soil, noise)',
      'Sample: point -> Monitoring point, sampled_at, parameter, value number, limit number, status (taken, analysed, exceeded)',
      'Incident: point -> Monitoring point, reported date, description long text, severity (low, medium, high), status (open, investigating, closed), photo'
    ].join('\n') },
  { id: 'research', industry: 'Research', title: 'Research Projects', prefix: 'rsch',
    summary: 'Research projects, experiments and the samples and data they produce.',
    spec: [
      'Research project: code, title, lead researcher, start date, end date, status (proposed, running, finished)',
      'Experiment: project -> Research project, title, started date, method long text, status (planned, running, analysing, done)',
      'Lab sample: experiment -> Experiment, label, collected date, storage location, notes long text'
    ].join('\n') }
];

function list() { return TEMPLATES.map((t) => ({ id: t.id, industry: t.industry, title: t.title, prefix: t.prefix, summary: t.summary, spec: t.spec })); }

module.exports = { list, TEMPLATES };
