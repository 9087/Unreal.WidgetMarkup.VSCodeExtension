import "reflect-metadata";
import * as ct from "class-transformer";
import { URI } from "vscode-uri";
import * as fs from "fs";

class TypeCache {

  static cache: Map<string, Type> = new Map<string, Type>();

  static getOrCreate(data: {name: string, super: string | null} | string): Type | string
  {
    if (typeof data === "string") {
      if (TypeCache.cache.has(data)) {
        return TypeCache.cache.get(data)!;
      }
      else {
        return data;
      }
    }
    else {
      const temp = ct.plainToInstance(data.super !== undefined ? Class : Type, data);
      if (!TypeCache.cache.has(data.name)) {
        this.add(temp);
      }
      else {
        const type = TypeCache.cache.get(data.name)!;
        Object.assign(type, temp);
      }
      return TypeCache.cache.get(data.name)!;
    }
  }

  static type({ value }: ct.TransformFnParams) {
    return TypeCache.getOrCreate(value);
  }

  static types({ value }: ct.TransformFnParams) {
    const typeArray = []
    for (let i = 0; i < value.length; i++) {
      typeArray.push(TypeCache.getOrCreate(value[i]))
    }
    return typeArray;
  }

  static add(type: Type) {
    TypeCache.cache.set(type.name, type);
  }

  static clear() {
    this.cache.clear();
    const objectClass = new Class();
    objectClass.name = "Object";
    this.add(objectClass);
  }
}

export class PropertyInfo {
  name: string | null = null;

  @ct.Transform(TypeCache.type)
  type: Type | null = null;

  hasSetter: boolean = false;
}

export interface FindPropertyParams {
  parentType?: Type | null;
}

export class Type {
  name: string = "";

  @ct.Type(() => PropertyInfo)
  properties: PropertyInfo[] = [];

  choices?: string[];

  *enumerateProperties() : Generator<PropertyInfo> {
    for (var i = 0; i < this.properties.length; i++) {
      yield this.properties[i];
    }
  }

  findPropertyByName(name: string, params?: FindPropertyParams) : PropertyInfo | null {
    for (const property of this.enumerateProperties()) {
      if (property.name == name) {
        return property;
      }
    }
    return null;
  }

  tryResolveSlotType(type: Type, params?: FindPropertyParams) : Type | null {
    if (type.name == "PanelSlot") {
      const parentType = params?.parentType ?? null;
      if (parentType != null) {
        if (parentType instanceof Class) {
          return parentType.slotClass;
        }
      }
    }
    return type;
  }

  findPropertyByPath(path: string, params?: FindPropertyParams) : PropertyInfo | null {
    const propertyNames = path.split(".");
    var type_ : Type | null = this;
    var propertyInfo : PropertyInfo | null = null;
    for (var i = 0; i < propertyNames.length; i++) {
      const propertyName = propertyNames[i];
      propertyInfo = type_.findPropertyByName(propertyName);
      if (propertyInfo == null) {
        return null;
      }
      type_ = propertyInfo.type;
      if (type_ == null) {
        return null;
      }
      type_ = this.tryResolveSlotType(type_, params);
      if (type_ == null) {
        return null;
      }
    }
    return propertyInfo;
  }

  getPropertyTypeByPath(path: string | null, params?: FindPropertyParams): Type | null {
    if (path != null) {
      if (path.endsWith(".")) {
        path = path.substring(0, path.length - 1);
      }
    }
    const propertyNames = path == null || path.length == 0 ? [] : path.split(".");
    var type : Type | null = this;
    for (const propertyName of propertyNames) {
      const property: PropertyInfo | null = type.findPropertyByName(propertyName);
      if (property == null) {
        type = null;
        break;
      }
      type = property.type;
      if (type == null) {
        break;
      }
      type = this.tryResolveSlotType(type, params);
      if (type == null) {
        break;
      }
    }
    return type;
  }

  getFollowingPropertiesByPath(path: string | null, params?: FindPropertyParams) : PropertyInfo[] {
    const type = this.getPropertyTypeByPath(path, params);
    if (type == null) {
      return []
    }
    const followingProperties : Array<PropertyInfo> = [];
    const names: Set<string> = new Set<string>();
    for (const property of type.enumerateProperties()) {
      if (property.name == null) {
        continue;
      }
      if (names.has(property.name)) {
        continue;
      }
      names.add(property.name);
      followingProperties.push(property);
    }
    return followingProperties;
  }
}

export enum SlotCapacityPolicy {
	None = 0,
	Single = 1,
	Multiple = 2,
}

export class Class extends Type {

  @ct.Transform(TypeCache.type)
  slotClass: Class | null = null;

  @ct.Transform(TypeCache.type)
  super: Class | null = null;

  @ct.Expose()
  slotCapacityPolicy: SlotCapacityPolicy = SlotCapacityPolicy.None;

  isChildOf(classOrName: Class | string) : boolean {
    var test = this.super;
    while (test != null) {
      if (classOrName instanceof Class) {
        if (test == classOrName) {
          return true;
        }
      }
      else if (typeof classOrName === "string") {
        if (test.name == classOrName) {
          return true;
        }
      }
      test = test.super;
    }
    return false;
  }

  *enumerateProperties() : Generator<PropertyInfo> {
    yield* super.enumerateProperties();
    var node : Type | null = this.super;
    while (node != null) {
      yield* node.enumerateProperties();
      if (node instanceof Class) {
        node = node.super;
      }
      else {
        node = null;
      }
    }
  }
}

export class TypeCollection {

  @ct.Transform(TypeCache.types)
	types?: Type[];

  @ct.Exclude()
  lookup: Map<string, Type> = new Map<string, Type>();

  getType(name: string): Type | null {
    if (!this.lookup.has(name)) {
      return null;
    }
    return this.lookup.get(name) ?? null;
  }

  getClass(name: string): Class | null {
    const type_ = this.getType(name);
    if (type_ instanceof Class) {
      return type_;
    }
    return null;
  }

  getInheritedClasses(classOrName: Class | string) : Class[] {
    var class_ : Class | null = null;
    if (typeof classOrName == "string") {
      class_ = this.getClass(classOrName);
    }
    else {
      class_ = classOrName;
    }
    const classes: Class[] = [];
    if (class_ == null) {
      return classes;
    }
    if (this.types == undefined) {
      return classes;
    }
    for (const type_ of this.types) {
      if (type_ instanceof Class) {
        if (type_.isChildOf(class_)) {
          classes.push(type_);
        }
      }
    }
    return classes;
  }

  static fromJSON(data: any): TypeCollection {
    TypeCache.clear();
    const lookup: Map<string, Type> = new Map<string, Type>();
    for (let i = 0; i < data.types.length; i++) {
      var type: Type | null = null;
      if (data.types[i].super !== undefined) {
        type = new Class();
        type.name = data.types[i].name; 
      }
      else {
        type = new Type();
        type.name = data.types[i].name; 
      }
      lookup.set(type!.name!, type);
      TypeCache.add(type);
    }
    const typeCollection = ct.plainToInstance(TypeCollection, data);
    typeCollection.lookup = lookup;
    return typeCollection;
  }

  static fromFile(uri: URI) {
    const content = fs.readFileSync(uri.fsPath);
    const json = JSON.parse(content.toString());
    return this.fromJSON(json);
  }
}