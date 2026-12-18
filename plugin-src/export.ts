// export: Save As PNG / JPEG / PSD / GIF / TIFF / PDF. The server checks the path and that the file appears.

commands.export = async (a) => {
  const doc = findDoc(a.document_id);
  if ((a.format === "png" || a.format === "gif") && !/rgb|gray/i.test(doc.mode)) fail("BAD_ARGS", `${a.format.toUpperCase()} can't hold ${doc.mode.replace(/ColorMode$|Mode$/, "")} colour.`, "Use tif, pdf, jpg or psd, or canvas convert mode rgb first.");
  return modal("export", null, async () => {
    let entry: unknown;
    try {
      entry = await uxp.storage.localFileSystem.createEntryWithUrl("file:" + a.path, { overwrite: true });
    } catch (e) {
      fail("NOT_FOUND", `Photoshop can't write ${a.path}: ${toErr(e).message}`, "The folder must exist.");
    }
    if (a.format === "tif" || a.format === "pdf") {
      // The DOM's saveAs has neither. Both keep CMYK and layers.
      const as = a.format === "tif" ? { _obj: "TIFF", byteOrder: { _enum: "platform", _value: "IBMPC" }, LZWCompression: true } : { _obj: "photoshopPDFFormat", pdfPresetFilename: "High Quality Print" };
      activate(doc);
      await play([{ _obj: "save", as, in: { _path: uxp.storage.localFileSystem.createSessionToken(entry), _kind: "local" }, copy: a.as_copy !== false, _options: { dialogOptions: "dontDisplay" } }], "export");
      return { path: a.path, format: a.format };
    }
    const opts: Record<string, unknown> = {};
    if (a.format === "jpg") opts.quality = a.quality ?? 10;
    await doc.saveAs[a.format as "png" | "jpg" | "psd" | "gif"](entry, opts, a.as_copy !== false);
    return { path: a.path, format: a.format };
  });
};
