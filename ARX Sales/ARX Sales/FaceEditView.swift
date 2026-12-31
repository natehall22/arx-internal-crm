import SwiftUI

// MARK: - Face Edit View
// Allows manual correction of auto-detected faces:
// - Override pitch (roof)
// - Add/remove openings (siding)
// - Delete the face if it's a false detection

struct FaceEditView: View {
    // One of these will be set
    var roofFace: RoofFace? = nil
    var wallFace: WallFace? = nil

    var onSaveRoof: ((RoofFace) -> Void)? = nil
    var onSaveWall: ((WallFace) -> Void)? = nil
    /// Called when the rep taps "Remove This Face" on a wall. Set with `.onRemoveWall { ... }` by the screen that owns the faces.
    var removeWallHandler: (() -> Void)? = nil

    @State private var editedRoof: RoofFace?
    @State private var editedWall: WallFace?
    @State private var showAddOpening = false
    @State private var newOpeningType: OpeningType = .window
    @State private var newOpeningWidth: Double = 3.0
    @State private var newOpeningHeight: Double = 4.0
    @Environment(\.dismiss) private var dismiss

    init(roofFace: RoofFace, onSave: @escaping (RoofFace) -> Void) {
        self.roofFace = roofFace
        self.onSaveRoof = onSave
        _editedRoof = State(initialValue: roofFace)
    }

    init(wallFace: WallFace, onSave: @escaping (WallFace) -> Void) {
        self.wallFace = wallFace
        self.onSaveWall = onSave
        _editedWall = State(initialValue: wallFace)
    }

    /// Returns a copy that removes the wall through `action` (the owning screen deletes it from the scan).
    func onRemoveWall(_ action: @escaping () -> Void) -> FaceEditView {
        var copy = self
        copy.removeWallHandler = action
        return copy
    }

    var body: some View {
        NavigationView {
            Group {
                if editedRoof != nil {
                    roofEditForm
                } else if editedWall != nil {
                    wallEditForm
                }
            }
            .navigationTitle("Edit Face")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button { save() } label: {
                        Text("Done")
                            .fontWeight(.semibold)
                    }
                }
            }
        }
    }

    // MARK: - Roof Edit

    private var roofEditForm: some View {
        Form {
            Section("Face Info") {
                if let face = editedRoof {
                    FormValueRow(label: "Detected Area", value: "\(Int(face.areaSqFt)) ft²")
                    FormValueRow(label: "Auto-detected Pitch", value: "\(face.pitchRise)/12")
                    FormValueRow(label: "Facing", value: face.label)
                }
            }

            Section("Override Pitch") {
                Text("If the detected pitch doesn't match the actual roof, select the correct value below.")
                    .font(.caption).foregroundColor(AppTheme.mutedText)
                Picker("Pitch", selection: Binding(
                    get: { editedRoof?.pitchRise ?? 6 },
                    set: { newVal in editedRoof?.pitchRise = newVal }
                )) {
                    ForEach(Array(0...18), id: \.self) { rise in
                        Text("\(rise)/12 — \(pitchDescription(rise))").tag(rise)
                    }
                }
                .pickerStyle(.wheel)
            }

            Section("Face Label") {
                TextField("Label", text: Binding(
                    get: { editedRoof?.label ?? "" },
                    set: { editedRoof?.label = $0 }
                ))
            }

            Section {
                Button(role: .destructive) {
                    // Mark for deletion — caller handles removal
                    dismiss()
                } label: {
                    Label("Remove This Face", systemImage: "trash")
                }
            }
        }
    }

    // MARK: - Wall Edit

    private var wallEditForm: some View {
        Form {
            Section("Face Info") {
                if let face = editedWall {
                    FormValueRow(label: "Gross Area", value: "\(Int(face.areaSqFt)) ft²")
                    FormValueRow(label: "Net Area", value: "\(Int(face.netAreaSqFt)) ft²")
                    FormValueRow(label: "Facing", value: face.label)
                }
            }

            // Openings list
            Section {
                if let wall = editedWall, wall.openings.isEmpty {
                    Text("No openings added yet.")
                        .foregroundColor(AppTheme.mutedText).font(.subheadline)
                } else if let wall = editedWall {
                    ForEach(wall.openings) { opening in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(opening.type.rawValue).font(.subheadline)
                                Text(String(format: "%.1f ft × %.1f ft = %.1f ft²",
                                            opening.widthFt, opening.heightFt, opening.areaSqFt))
                                    .font(.caption).foregroundColor(AppTheme.mutedText)
                            }
                            Spacer()
                            Text("−\(Int(opening.areaSqFt)) ft²")
                                .font(.caption).foregroundColor(AppTheme.errorText)
                        }
                    }
                    .onDelete { indices in
                        editedWall?.openings.remove(atOffsets: indices)
                        editedWall?.recalcNet()
                    }
                }
                Button {
                    newOpeningType = .window
                    newOpeningWidth  = OpeningType.window.defaultSize.width
                    newOpeningHeight = OpeningType.window.defaultSize.height
                    showAddOpening = true
                } label: {
                    Label("Add Opening", systemImage: "plus")
                }
            } header: {
                Text("Openings (windows, doors)")
            } footer: {
                if let wall = editedWall, !wall.openings.isEmpty {
                    Text("Total deducted: \(Int(wall.areaSqFt - wall.netAreaSqFt)) ft²")
                }
            }

            // Gable (siding only): the triangle above the wall. Left blank = not sent, so a gable already saved is kept.
            Section {
                HStack {
                    Text("Base (ft)")
                    Spacer()
                    TextField("0", value: Binding(
                        get: { editedWall?.gableBaseFt },
                        set: { editedWall?.gableBaseFt = $0; if $0 != nil { editedWall?.gableCleared = false } }
                    ), format: .number)
                    .keyboardType(.decimalPad).multilineTextAlignment(.trailing).frame(width: 90)
                }
                HStack {
                    Text("Height (ft)")
                    Spacer()
                    TextField("0", value: Binding(
                        get: { editedWall?.gableHeightFt },
                        set: { editedWall?.gableHeightFt = $0; if $0 != nil { editedWall?.gableCleared = false } }
                    ), format: .number)
                    .keyboardType(.decimalPad).multilineTextAlignment(.trailing).frame(width: 90)
                }
                // Always offered: a gable saved earlier on the server can only be removed from here.
                Toggle("No gable on this wall (remove the saved one)", isOn: Binding(
                    get: { editedWall?.gableCleared ?? false },
                    set: { on in
                        editedWall?.gableCleared = on
                        if on { editedWall?.gableBaseFt = nil; editedWall?.gableHeightFt = nil }
                    }
                ))
            } header: {
                Text("Gable (optional)")
            } footer: {
                Text("Only if this wall has a gable triangle. Base × height ÷ 2 is added to the siding on the web.")
            }

            Section("Face Label") {
                TextField("Label", text: Binding(
                    get: { editedWall?.label ?? "" },
                    set: { editedWall?.label = $0 }
                ))
            }

            Section {
                Button(role: .destructive) {
                    // Wall faces: actually remove it from the scan (this used to only close the sheet).
                    removeWallHandler?()
                    dismiss()
                } label: {
                    Label("Remove This Face", systemImage: "trash")
                }
            }
        }
        .sheet(isPresented: $showAddOpening) {
            AddOpeningSheet(
                type: $newOpeningType,
                width: $newOpeningWidth,
                height: $newOpeningHeight
            ) {
                let opening = Opening(type: newOpeningType, widthFt: newOpeningWidth, heightFt: newOpeningHeight)
                editedWall?.openings.append(opening)
                editedWall?.recalcNet()
            }
            .mediumSheetPresentation()
        }
    }

    // MARK: - Save

    private func save() {
        if let face = editedRoof { onSaveRoof?(face) }
        if let face = editedWall { onSaveWall?(face) }
        dismiss()
    }

    private func pitchDescription(_ rise: Int) -> String {
        switch rise {
        case 0...2:   return "Flat"
        case 3...5:   return "Low"
        case 6...9:   return "Standard"
        case 10...12: return "Steep"
        default:      return "Very Steep"
        }
    }
}

// MARK: - Add Opening Sheet

struct AddOpeningSheet: View {
    @Binding var type: OpeningType
    @Binding var width: Double
    @Binding var height: Double
    let onAdd: () -> Void
    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var theme = AppTheme.shared

    var area: Double { width * height }

    var body: some View {
        NavigationView {
            Form {
                Section("Type") {
                    Picker("Opening Type", selection: $type) {
                        ForEach([OpeningType.window, .door, .garage, .other], id: \.self) { t in
                            Text(t.rawValue).tag(t)
                        }
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: type) { t in
                        width  = t.defaultSize.width
                        height = t.defaultSize.height
                    }
                }

                Section("Dimensions") {
                    HStack {
                        Text("Width")
                        Spacer()
                        Text(String(format: "%.1f ft", width))
                            .foregroundColor(AppTheme.mutedText)
                    }
                    Slider(value: $width, in: 1...20, step: 0.5)

                    HStack {
                        Text("Height")
                        Spacer()
                        Text(String(format: "%.1f ft", height))
                            .foregroundColor(AppTheme.mutedText)
                    }
                    Slider(value: $height, in: 1...12, step: 0.5)

                    FormValueRow(
                        label: "Area",
                        value: String(format: "%.1f ft²", area),
                        valueForeground: AppTheme.mutedText,
                        valueWeight: .semibold
                    )
                }

                Section {
                    Button {
                        onAdd()
                        dismiss()
                    } label: {
                        Text("Add Opening")
                            .fontWeight(.semibold).frame(maxWidth: .infinity).foregroundColor(theme.onAccent)
                    }
                    .listRowBackground(theme.accentGradient)
                }
            }
            .navigationTitle("Add Opening").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }
}
