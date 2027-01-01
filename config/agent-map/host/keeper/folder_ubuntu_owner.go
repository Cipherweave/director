package keeper

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

func (d *nativeFolder) ubuntuOwnerPath(id string) string {
	return filepath.Join(d.path, "ubuntu-"+id+".owner")
}

func (d *nativeFolder) ubuntuOwner(id string) (Process, error) {
	var owner Process
	file, err := os.Open(d.ubuntuOwnerPath(id))
	if err != nil {
		return owner, err
	}
	err = errors.Join(folderDecode(file, &owner), file.Close())
	if err == nil && (owner.PID <= 0 || owner.Birth == "") {
		err = errors.New("invalid Ubuntu keeper identity")
	}
	return owner, err
}

// guardUbuntu publishes the immutable Ubuntu identity before the first record.
// A taker needs this identity if a Windows proxy died during an in-place write.
func (d *nativeFolder) guardUbuntu(row Row) error {
	owner, err := d.ubuntuOwner(row.ID)
	if err == nil {
		if owner != row.Keeper {
			return ErrHeld
		}
		return nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return err
	}

	body, err := folderEncode(row.Keeper)
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(d.answerDir(), "pending-answer-owner-")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	_, err = temp.Write(body)
	if err := errors.Join(err, temp.Close()); err != nil {
		return err
	}
	return os.Link(temp.Name(), d.ubuntuOwnerPath(row.ID))
}
