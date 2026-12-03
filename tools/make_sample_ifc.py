import sys, numpy as np, ifcopenshell, ifcopenshell.api as api
out = sys.argv[1]
m = api.run("project.create_file", version="IFC4")
proj = api.run("root.create_entity", m, ifc_class="IfcProject", name="ArtifactCenter")
api.run("unit.assign_unit", m)
ctx = api.run("context.add_context", m, context_type="Model")
body = api.run("context.add_context", m, context_type="Model", context_identifier="Body", target_view="MODEL_VIEW", parent=ctx)
site = api.run("root.create_entity", m, ifc_class="IfcSite", name="Site")
bldg = api.run("root.create_entity", m, ifc_class="IfcBuilding", name="출토유물분석연구센터")
api.run("aggregate.assign_object", m, relating_object=proj, products=[site])
api.run("aggregate.assign_object", m, relating_object=site, products=[bldg])
H = 4.5; T = 0.25; W, D = 30.0, 20.0
def place(el, x, y, z, rot=0):
    mat = np.eye(4); c, s = np.cos(rot), np.sin(rot)
    mat[:3,:3] = [[c,-s,0],[s,c,0],[0,0,1]]; mat[:3,3] = [x,y,z]
    api.run("geometry.edit_object_placement", m, product=el, matrix=mat, is_si=True)
floors = {
 "1F": [("101","일반수장고",0,0,12,10),("102","특수수장고",12,0,20,10),("103","포장해체실",20,0,30,10),
        ("104","등록실",0,10,10,20),("105","로비",10,10,20,20),("106","사진촬영실",20,10,30,20)],
 "2F": [("201","보존처리실",0,0,15,10),("202","분석실험실",15,0,30,10),
        ("203","연구실",0,10,10,20),("204","세미나실",10,10,20,20),("205","자료실",20,10,30,20)],
}
for i,(fname, rooms) in enumerate(floors.items()):
    z = i*H
    st = api.run("root.create_entity", m, ifc_class="IfcBuildingStorey", name=fname)
    st.Elevation = z
    api.run("aggregate.assign_object", m, relating_object=bldg, products=[st])
    place(st, 0, 0, z)
    # floor slab
    sl = api.run("root.create_entity", m, ifc_class="IfcSlab", name=f"{fname} 바닥 슬래브")
    rep = api.run("geometry.add_slab_representation", m, context=body, depth=0.3, polyline=[(0,0),(W,0),(W,D),(0,D)])
    api.run("geometry.assign_representation", m, product=sl, representation=rep)
    place(sl, 0, 0, z)
    api.run("spatial.assign_container", m, relating_structure=st, products=[sl])
    # walls: exterior + room boundaries (dedup segments)
    segs = set()
    for (_,_,x0,y0,x1,y1) in rooms:
        segs |= {(x0,y0,x1,y0),(x0,y1,x1,y1),(x0,y0,x0,y1),(x1,y0,x1,y1)}
    for (x0,y0,x1,y1) in sorted(segs):
        ext = (y0==y1 and y0 in (0,D)) or (x0==x1 and x0 in (0,W))
        wl = api.run("root.create_entity", m, ifc_class="IfcWall", name="외벽" if ext else "내벽")
        L = abs(x1-x0) + abs(y1-y0)
        rep = api.run("geometry.add_wall_representation", m, context=body, length=L, height=H-0.3, thickness=T if ext else 0.15)
        api.run("geometry.assign_representation", m, product=wl, representation=rep)
        if y0==y1: place(wl, x0, y0 - (T if ext else 0.15)/2, z+0.3, 0)
        else: place(wl, x0 + (T if ext else 0.15)/2, y0, z+0.3, np.pi/2)
        api.run("spatial.assign_container", m, relating_structure=st, products=[wl])
    # spaces
    for (num,name,x0,y0,x1,y1) in rooms:
        sp = api.run("root.create_entity", m, ifc_class="IfcSpace", name=num)
        sp.LongName = name
        rep = api.run("geometry.add_slab_representation", m, context=body, depth=3.2, polyline=[(x0,y0),(x1,y0),(x1,y1),(x0,y1)])
        api.run("geometry.assign_representation", m, product=sp, representation=rep)
        place(sp, 0, 0, z+0.3)
        api.run("aggregate.assign_object", m, relating_object=st, products=[sp])
        ps = api.run("pset.add_pset", m, product=sp, name="Pset_SpaceCommon")
        api.run("pset.edit_pset", m, pset=ps, properties={"Reference": num})
# roof
rf = api.run("root.create_entity", m, ifc_class="IfcRoof", name="지붕")
rep = api.run("geometry.add_slab_representation", m, context=body, depth=0.3, polyline=[(0,0),(W,0),(W,D),(0,D)])
api.run("geometry.assign_representation", m, product=rf, representation=rep)
place(rf, 0, 0, 2*H)
api.run("spatial.assign_container", m, relating_structure=st, products=[rf])
m.write(out)
print(len(m.by_type("IfcSpace")), "spaces", len(m.by_type("IfcWall")), "walls")
