// Intermediate representation produced by the parser and consumed by the
// transformer. Keep this small and language-agnostic so the transformer
// stays decoupled from the Java CST library.

export interface JavaFile {
  packageName?: string;
  imports: string[];
  classes: JavaClass[];
}

export interface JavaClass {
  name: string;
  superClass?: string;
  modifiers: string[];                  // public, final, abstract...
  annotations: JavaAnnotation[];
  fields: JavaField[];
  methods: JavaMethod[];
}

export interface JavaField {
  name: string;
  type: string;                         // raw type text, e.g. "By", "String"
  modifiers: string[];                  // public, private, final, static...
  annotations: JavaAnnotation[];
  initializer?: string;                 // raw source, e.g. `By.id("x")`
}

export interface JavaMethod {
  name: string;
  returnType: string;
  parameters: JavaParameter[];
  modifiers: string[];
  annotations: JavaAnnotation[];
  body: string;                         // raw source between the outer braces
}

export interface JavaParameter {
  name: string;
  type: string;
}

export interface JavaAnnotation {
  name: string;                         // bare name, no `@`
  args: Record<string, string>;         // `@FindBy(id="x")` → { id: "x" }; positional args use keys "_0", "_1", ...
  raw: string;                          // original text for fall-back rendering
}
