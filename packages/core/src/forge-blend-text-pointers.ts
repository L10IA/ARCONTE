// Punteros `char *` (struct.miembro) del SDNA que Blender 5.3 lleva embebido en su ejecutable: la unión de sus
// dos tablas de Blender, sin las de Bullet. Blender empareja los miembros por nombre y lee estos punteros como
// cadena con su propio tipo, así que un archivo no puede ocultarlos redeclarándolos (`int *string`).
// Se regenera leyendo los bloques `SDNANAME` del ejecutable de cada versión nueva de Blender que se admita.
export const blenderTextPointers: ReadonlySet<string> = new Set([
  'ARegion.headerstr', 'ARegion_Runtime.category', 'AnimOverride.rna_path', 'AssetCatalogPathLink.path',
  'AssetMetaData.author', 'AssetMetaData.copyright', 'AssetMetaData.description', 'AssetMetaData.license',
  'AssetShelfSettings.active_catalog_path', 'AssetWeakReference.asset_library_identifier',
  'AssetWeakReference.relative_asset_identifier', 'Attribute.name', 'Camera.custom_bytecode', 'ConsoleLine.line',
  'Curve.str', 'Curves.surface_uv_map', 'DriverTarget.rna_path', 'FCurve.rna_path',
  'GeometryNodeAssetTraits.node_tool_idname', 'GeometryNodeClosureToListItem.name', 'GeometryNodeFieldToGridItem.name',
  'GeometryNodeFieldToListItem.name', 'GpencilModifierData.error', 'GreasePencilLayer.parsubstr',
  'GreasePencilLayer.viewlayername', 'GreasePencilLayerMask.layer_name', 'GreasePencilLayerTreeNode.name',
  'IDOverrideLibraryProperty.rna_path', 'IDOverrideLibraryPropertyOperation.label',
  'IDOverrideLibraryPropertyOperation.subitem_local_name', 'IDOverrideLibraryPropertyOperation.subitem_reference_name',
  'IDOverrideLibraryPropertyOperation.tooltip', 'IDPropertyUIData.description', 'IDPropertyUIDataEnumItem.description',
  'IDPropertyUIDataEnumItem.identifier', 'IDPropertyUIDataEnumItem.name', 'IDPropertyUIDataString.default_value',
  'KS_Path.rna_path', 'LayoutPanelState.idname', 'LightCacheTexture.data', 'Mesh.active_color_attribute',
  'Mesh.active_uv_map_attribute', 'Mesh.clone_uv_map_attribute', 'Mesh.default_color_attribute',
  'Mesh.default_uv_map_attribute', 'Mesh.stencil_uv_map_attribute', 'ModifierData.error',
  'ModifierViewerPathElem.modifier_name', 'NamedBrushAssetReference.name', 'NodeClosureInputItem.name',
  'NodeClosureOutputItem.name', 'NodeCombineBundleItem.name', 'NodeComment.text', 'NodeCompositorFileOutputItem.name',
  'NodeCryptomatte.matte_id', 'NodeEnumItem.description', 'NodeEnumItem.name', 'NodeEvaluateClosureInputItem.name',
  'NodeEvaluateClosureOutputItem.name', 'NodeForeachGeometryElementGenerationItem.name',
  'NodeForeachGeometryElementInputItem.name', 'NodeForeachGeometryElementMainItem.name',
  'NodeFunctionFormatStringItem.name', 'NodeGeometryAttributeCaptureItem.name', 'NodeGeometryBakeItem.name',
  'NodeGeometryRasterizePointsItem.name', 'NodeGeometryViewerItem.name', 'NodeImageMultiFile.file_name',
  'NodeInputString.string', 'NodeRaycastSampleAttributeItem.name', 'NodeRepeatItem.name',
  'NodeSeparateBundleItem.name', 'NodeShaderScript.bytecode', 'NodeSimulationItem.name',
  'NodesModifierBake.directory', 'NodesModifierBakeFile.name', 'NodesModifierData.simulation_bake_directory',
  'NodesModifierDataBlock.id_name', 'NodesModifierDataBlock.lib_name', 'Object.matbits', 'Panel.drawname',
  'PointCache.cached_frames', 'Sequence.scene_view_layer_name', 'ShaderFxData.error',
  'SpreadsheetBundlePathElem.identifier', 'SpreadsheetColumn.display_name', 'SpreadsheetColumnID.name',
  'SpreadsheetRowFilter.value_string', 'TexPaintSlot.attribute_name', 'TexPaintSlot.uvname', 'Text.name',
  'TextLine.format', 'TextLine.line', 'TextVars.text_ptr', 'ViewerPathElem.ui_name',
  'bGeometryAttributeConstraint.attribute_name', 'bNodeSocket.default_attribute_name', 'bNodeTree.description',
  'bNodeTreeInterfacePanel.description', 'bNodeTreeInterfacePanel.name', 'bNodeTreeInterfaceSocket.default_attribute_name',
  'bNodeTreeInterfaceSocket.description', 'bNodeTreeInterfaceSocket.identifier', 'bNodeTreeInterfaceSocket.name',
  'bNodeTreeInterfaceSocket.socket_type', 'bUserAssetLibrary.auth_token', 'bUserAssetLibrary.invalid_uuid',
  'bUserExtensionRepo.access_token', 'uiTextboxStateLink.idname',
]);

// Punteros `void *` que Blender 5.3 lee como un `bNodeSocketValue*` elegido por el tipo del socket, sin comprobar el
// tipo del bloque. Una cadena de socket alimenta, por ejemplo, la ruta de los nodos Import de Geometry Nodes.
export const blenderSocketValuePointers: ReadonlySet<string> = new Set([
  'bNodeSocket.default_value', 'bNodeTreeInterfaceSocket.socket_data',
]);

// Punteros `char *` de ruta que Blender 5.3 expande como plantilla (`{modifier_name}`, `{scene_name}`) y lee al
// evaluar la escena: los directorios de horneado. Las demás rutas con plantilla son de salida, y el render las anula.
export const blenderTemplatePathPointers: ReadonlySet<string> = new Set([
  'NodesModifierBake.directory', 'NodesModifierData.simulation_bake_directory',
]);

/** Tamaño de `bNodeSocketValueString` en Blender 5.3. Blender no lee como ese struct un bloque menor, una vez
 * redondeado su tamaño a 4 bytes. */
export const blenderSocketStringBytes = 1032;
