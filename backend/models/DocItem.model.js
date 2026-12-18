import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Who can see and change an item, on top of its owner and administrators:
 *   private — only the owner (and people it is shared with)
 *   view    — everyone in the workspace can view
 *   edit    — everyone in the workspace can view, rename, upload new versions and add files
 * A folder's setting also applies to everything inside it. People can also be added one by one
 * (`access`), as viewers or editors.
 */
export const DOC_VISIBILITY = ['private', 'view', 'edit'];
export const MAX_VERSIONS = 20;

const versionSchema = new mongoose.Schema(
  {
    no: { type: Number, required: true },
    fileId: { type: ObjectId, required: true }, // GridFS file; a restored version reuses its original file
    size: { type: Number, required: true },
    mimeType: { type: String, required: true },
    ext: { type: String, required: true },
    originalName: { type: String, maxlength: 255 },
    sha256: { type: String },
    note: { type: String, trim: true, maxlength: 300 },
    restoredFrom: { type: Number }, // version number this one was restored from
    uploadedBy: { type: ObjectId, ref: 'User' },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const docItemSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    kind: { type: String, enum: ['file', 'folder'], required: true },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    parentId: { type: ObjectId, ref: 'DocItem', default: null },
    ancestors: { type: [ObjectId], default: [] }, // root first; kept in step with parentId
    ownerId: { type: ObjectId, ref: 'User' },
    visibility: { type: String, enum: DOC_VISIBILITY, default: 'private' },
    tags: { type: [String], default: [] },
    starredBy: { type: [ObjectId], default: [] },
    // People it is shared with, beyond its visibility. Like visibility, a folder's list covers its contents.
    access: {
      type: [
        {
          _id: false,
          userId: { type: ObjectId, ref: 'User', required: true },
          role: { type: String, enum: ['viewer', 'editor'], default: 'viewer' },
          addedBy: { type: ObjectId, ref: 'User' },
          addedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
    projectIds: { type: [ObjectId], ref: 'Project', default: [] }, // projects it is attached to

    // Files only. The last entry is the current version.
    versions: { type: [versionSchema], default: undefined },
    pages: { type: Number, min: 0 },
    // Text read from the file in the browser (PDF text layer, plain text) for searching inside documents.
    contentText: { type: String, maxlength: 200000, select: false },
    thumbnail: {
      type: { data: Buffer, mimeType: String, version: Number },
      select: false,
      default: undefined,
    },
    hasThumbnail: { type: Boolean, default: false },
    derivedVersion: { type: Number }, // the version the page count, preview and search text were read from

    clientIds: { type: [ObjectId], ref: 'Client', default: [] },
    demo: { type: Boolean, default: false }, // sample content from the seed script
    updatedBy: { type: ObjectId, ref: 'User' },

    // Trash: kept for TRASH_DAYS, then the item and its files are removed for good.
    deleted: { type: Boolean, default: false },
    deletedAt: { type: Date },
    deletedBy: { type: ObjectId, ref: 'User' },
    trashBatch: { type: String }, // items trashed together (a folder and its contents) restore together
  },
  { timestamps: true }
);

docItemSchema.index({ tenantId: 1, deleted: 1, parentId: 1 });
docItemSchema.index({ tenantId: 1, ancestors: 1 });
docItemSchema.index({ tenantId: 1, deleted: 1, deletedAt: 1 });
docItemSchema.index({ 'versions.fileId': 1 });
docItemSchema.index({ tenantId: 1, 'access.userId': 1 });
docItemSchema.index({ tenantId: 1, projectIds: 1 });
docItemSchema.index({ tenantId: 1, clientIds: 1 });
docItemSchema.index(
  { name: 'text', description: 'text', tags: 'text', contentText: 'text' },
  { weights: { name: 10, tags: 5, description: 3, contentText: 1 }, name: 'doc_text', default_language: 'none' }
);

export default mongoose.model('DocItem', docItemSchema);
