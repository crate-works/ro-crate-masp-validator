const { expect } = require("chai");
const { ROCrate } = require("ro-crate");
const { MaspValidator } = require("../lib/masp-validator");

// The validator compares terms by full IRI, so a profile or target crate can
// write a property or type as a short term ("domainIncludes"), a prefixed
// name ("schema:domainIncludes") or a full IRI
// ("http://schema.org/domainIncludes") and get the same result.

const CONTEXT = [
  "https://w3id.org/ro/crate/1.2/context",
  { "@vocab": "http://schema.org/", sh: "http://www.w3.org/ns/shacl#" },
];

const HEAD = [
  {
    "@id": "ro-crate-metadata.json",
    "@type": "CreativeWork",
    conformsTo: { "@id": "https://w3id.org/ro/crate/1.2" },
    about: { "@id": "./" },
  },
];

// A profile requiring at least one Person, whose email must contain "@".
// `spell` controls how each term in the email rule is written.
function profile(spell = {}) {
  const k = { domainIncludes: "domainIncludes", rangeIncludes: "rangeIncludes", minCount: "sh:minCount", ...spell };
  return {
    "@context": CONTEXT,
    "@graph": [
      ...HEAD,
      { "@id": "./", "@type": ["Dataset", "Profile"], name: "Term resolution test", hasResource: [{ "@id": "#schema" }] },
      {
        "@id": "#schema",
        "@type": "ResourceDescriptor",
        hasRole: { "@id": "http://www.w3.org/ns/dx/prof/role/schema" },
        hasPart: [{ "@id": "#class_Person" }, { "@id": "#prop_email" }, { "@id": "#value_email" }],
      },
      {
        "@id": "#class_Person",
        "@type": spell.classType || "rdfs:Class",
        name: "Person",
        "prov:specializationOf": { "@id": "http://schema.org/Person" },
        "sh:minCount": 1,
      },
      {
        "@id": "#prop_email",
        "@type": "rdf:Property",
        "rdfs:label": spell.label || "email",
        ...(spell.specializationOf ? { "prov:specializationOf": { "@id": spell.specializationOf } } : {}),
        [k.domainIncludes]: { "@id": "#class_Person" },
        [k.rangeIncludes]: { "@id": "#value_email" },
        [k.minCount]: 1,
      },
      { "@id": "#value_email", "@type": "PropertyValue", name: "email pattern", value: "/@/", "sh:minCount": 1 },
    ],
  };
}

// A crate with one Person. `emailKey` is how the email property is written;
// pass email = undefined to leave it out.
function target(email, { emailKey = "email", context = CONTEXT } = {}) {
  const person = { "@id": "#p", "@type": "Person", name: "A person" };
  if (email !== undefined) person[emailKey] = email;
  return {
    "@context": context,
    "@graph": [...HEAD, { "@id": "./", "@type": "Dataset", name: "x", author: { "@id": "#p" } }, person],
  };
}

async function validate(profileJson, targetJson) {
  const validator = new MaspValidator(new ROCrate(profileJson, { array: true, link: true }));
  const results = await validator.validateCrate(new ROCrate(targetJson, { array: true, link: true }));
  return { validator, results, emailResult: results.rules["#prop_email"]?.["#p"] };
}

describe("MaspValidator – terms compared by full IRI", function () {
  this.timeout(10000);

  describe("profile rule keys", function () {
    const spellings = {
      "short terms": {},
      "prefixed names": { domainIncludes: "schema:domainIncludes", rangeIncludes: "schema:rangeIncludes" },
      "full IRIs": {
        domainIncludes: "http://schema.org/domainIncludes",
        rangeIncludes: "http://schema.org/rangeIncludes",
        minCount: "http://www.w3.org/ns/shacl#minCount",
      },
    };

    for (const [label, spell] of Object.entries(spellings)) {
      it(`applies a rule written with ${label}`, async function () {
        const good = await validate(profile(spell), target("a@b.org"));
        expect(good.results.error).to.eql([]);

        const missing = await validate(profile(spell), target(undefined));
        expect(missing.emailResult?.info?.[0]?.message).to.match(/missing required property email/);

        const bad = await validate(profile(spell), target("not-an-address"));
        expect(bad.emailResult?.info?.[0]?.message).to.match(/value constraint #value_email/);
      });
    }

    it("lists a rule written with schema:domainIncludes in the editor definitions", async function () {
      const { validator } = await validate(profile(spellings["prefixed names"]), target("a@b.org"));
      const inputs = validator.getDefinitionsForType("Person");
      expect(inputs.map((d) => d.name)).to.eql(["email"]);
      expect(inputs[0].required).to.equal(true);
    });

    it("recognises a class rule typed with the full rdfs:Class IRI", async function () {
      const spell = { classType: "http://www.w3.org/2000/01/rdf-schema#Class" };
      const { validator, results } = await validate(profile(spell), target(undefined));
      expect(Object.keys(validator.rules.classes)).to.include("#class_Person");
      expect(results.error.some((e) => /Person/.test(e.message))).to.equal(true);
    });
  });

  describe("target crate keys", function () {
    for (const emailKey of ["email", "schema:email", "http://schema.org/email"]) {
      it(`finds the property when the crate writes it as ${emailKey}`, async function () {
        const good = await validate(profile(), target("a@b.org", { emailKey }));
        expect(good.results.error).to.eql([]);

        const bad = await validate(profile(), target("not-an-address", { emailKey }));
        expect(bad.emailResult?.info?.[0]?.message).to.match(/value constraint #value_email/);
      });
    }

    it("does not match a key that the crate's context maps to a different IRI", async function () {
      // "email" here means example.org's email, not schema.org's.
      const context = [...CONTEXT, { email: "http://example.org/terms#email" }];
      const { emailResult } = await validate(profile(), target("a@b.org", { context }));
      expect(emailResult?.info?.[0]?.message).to.match(/missing required property email/);
    });
  });

  describe("which property a rule constrains", function () {
    it("uses prov:specializationOf over the label", async function () {
      // The label is only a display name; the rule is about schema:email.
      const spell = { label: "Contact email", specializationOf: "http://schema.org/email" };
      const good = await validate(profile(spell), target("a@b.org"));
      expect(good.results.error).to.eql([]);
      expect(good.validator.rules.properties["#prop_email"].propertyIri).to.equal("http://schema.org/email");

      const missing = await validate(profile(spell), target(undefined));
      expect(missing.emailResult?.info?.[0]?.message).to.match(/missing required property/);
    });
  });
});
